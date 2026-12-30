"""Headless Blender 4.5 blueprint renderer with digest caching and pure-Python SVG fallback."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Sequence

from .ir import build_airframe_geometry_ir
from .svg_fallback import render_ir_svg

Row = dict[str, Any]

DEFAULT_BLENDER_PATHS: tuple[str, ...] = (r"D:\3D-Tools\Blender 4.5\blender.exe",)
PROJECT_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = PROJECT_ROOT / "tmp" / "blueprint_cache"
WORKER_PATH = Path(__file__).with_name("_blender_worker.py")
RENDER_TIMEOUT_S = 45
RENDERER_VERSION = "v3"
ALLOWED_STYLES = ("blueprint", "cutaway")
ALLOWED_VIEWS = ("side", "section", "iso")
ALLOWED_FORMATS = ("png", "svg", "glb", "blend")
FORMAT_FILES = {
    "png": "render.png",
    "svg": "render.svg",
    "glb": "model.glb",
    "blend": "model.blend",
}
_SAFE_ID_RE = re.compile(r"^[0-9a-zA-Z_-]{1,48}$")
_DIGEST_RE = re.compile(r"^[0-9a-f]{16}$")

_DETECT_LOCK = threading.Lock()
_DETECT_CACHE: dict[str, Row] = {}
_CACHE_LOCKS_GUARD = threading.Lock()
_CACHE_LOCKS: dict[str, threading.Lock] = {}


def _get_cache_lock(key: str) -> threading.Lock:
    """Return a per-cache-key mutex preventing concurrent duplicate Blender spawns."""
    with _CACHE_LOCKS_GUARD:
        lock = _CACHE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _CACHE_LOCKS[key] = lock
        return lock


def _candidate_blender_path() -> str | None:
    """Probe ``BLENDER_PATH``, system ``PATH``, and default local installation path."""
    env_path = os.environ.get("BLENDER_PATH", "").strip()
    if env_path:
        return env_path if Path(env_path).is_file() else None
    found = shutil.which("blender")
    if found:
        return found
    for fallback in DEFAULT_BLENDER_PATHS:
        if Path(fallback).is_file():
            return fallback
    return None


def detect_blender(*, refresh: bool = False) -> Row:
    """Detect local Blender executable and cache its version string."""
    env_key = os.environ.get("BLENDER_PATH", "").strip()
    with _DETECT_LOCK:
        if not refresh and env_key in _DETECT_CACHE:
            return dict(_DETECT_CACHE[env_key])
        exe = _candidate_blender_path()
        if not exe:
            info: Row = {"available": False, "path": None, "version": None, "message": "未检测到 Blender 可执行文件"}
            _DETECT_CACHE[env_key] = info
            return dict(info)
        try:
            proc = subprocess.run(
                [exe, "--version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            first_line = (proc.stdout or proc.stderr or "").splitlines()
            version = first_line[0].strip() if first_line else "unknown"
            info = {
                "available": proc.returncode == 0,
                "path": exe,
                "version": version if proc.returncode == 0 else None,
                "message": "ok" if proc.returncode == 0 else f"Blender 版本探测失败（exit {proc.returncode}）",
            }
        except (OSError, subprocess.SubprocessError) as exc:
            info = {"available": False, "path": exe, "version": None, "message": str(exc)}
        _DETECT_CACHE[env_key] = info
        return dict(info)


COMPLETE_MARKER = ".complete"


def _normalize_frame_id(frame_id: str | None) -> str | None:
    """Normalize an optional station ID to a cache-safe token without double underscores."""
    if frame_id is None:
        return None
    text = str(frame_id).strip()
    if not text:
        return None
    if _SAFE_ID_RE.match(text) and "__" not in text:
        return text
    return f"h{hashlib.sha256(text.encode('utf-8')).hexdigest()[:12]}"


def _is_valid_png(data: bytes) -> bool:
    """Validate PNG signature, positive IHDR dimensions, and complete chunk stream ending at IEND."""
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return False
    ihdr_len, ihdr_type = struct.unpack(">I4s", data[8:16])
    if ihdr_len != 13 or ihdr_type != b"IHDR":
        return False
    width, height = struct.unpack(">II", data[16:24])
    if width == 0 or height == 0:
        return False
    offset = 8
    total = len(data)
    while offset + 12 <= total:
        chunk_len, chunk_type = struct.unpack(">I4s", data[offset:offset + 8])
        next_offset = offset + 12 + chunk_len
        if next_offset > total:
            return False
        if chunk_type == b"IEND":
            return chunk_len == 0 and next_offset == total
        offset = next_offset
    return False


def _is_valid_artifact(path: Path, fmt: str) -> bool:
    """Verify an output artifact exists and passes format-specific structural integrity checks."""
    try:
        if not path.is_file():
            return False
        size = path.stat().st_size
        if size == 0:
            return False
        if fmt == "png":
            return _is_valid_png(path.read_bytes())
        if fmt == "svg":
            text = path.read_text(encoding="utf-8", errors="replace")
            return "<svg" in text and "</svg>" in text
        if fmt == "glb":
            data = path.read_bytes()
            if len(data) < 12 or data[:4] != b"glTF":
                return False
            declared_len = struct.unpack("<I", data[8:12])[0]
            return declared_len == len(data)
        if fmt == "blend":
            if size < 1024:
                return False
            with path.open("rb") as fh:
                head = fh.read(7)
            return head.startswith(b"BLENDER") or head.startswith(b"\x28\xb5\x2f\xfd") or head.startswith(b"\x1f\x8b")
        return True
    except OSError:
        return False


def _replace_dir_atomic(stage_dir: Path, target_dir: Path) -> None:
    """Atomically promote a validated staging directory into ``target_dir``."""
    backup_dir: Path | None = None
    if target_dir.exists():
        backup_dir = target_dir.parent / f"{target_dir.name}.old.{uuid.uuid4().hex}"
        target_dir.rename(backup_dir)
    try:
        stage_dir.rename(target_dir)
    except Exception:
        if backup_dir is not None and backup_dir.exists() and not target_dir.exists():
            backup_dir.rename(target_dir)
        raise
    if backup_dir is not None:
        shutil.rmtree(backup_dir, ignore_errors=True)


def cache_slot_name(style: str, view: str, width: int, height: int, frame_id: str | None = None) -> str:
    """Return the deterministic cache subdirectory name inside ``tmp/blueprint_cache/<digest>/``."""
    norm_frame = _normalize_frame_id(frame_id)
    if norm_frame is not None:
        return f"{style}_{view}_{norm_frame}_{width}x{height}"
    return f"{style}_{view}_{width}x{height}"


def _asset_urls(digest: str, slot: str, out_dir: Path, formats: Sequence[str]) -> dict[str, str]:
    """Map generated asset formats to API asset URLs."""
    urls: dict[str, str] = {}
    for fmt in formats:
        fname = FORMAT_FILES[fmt]
        if (out_dir / fname).is_file():
            urls[fmt] = f"/api/aircraft/blueprint-asset/{digest}/{slot}__{fname}"
    return urls


def render_airframe_blueprint(
    project_or_model: Row,
    *,
    style: str = "blueprint",
    view: str = "side",
    frame_id: str | None = None,
    formats: Sequence[str] = ("png", "svg"),
    width: int = 1280,
    height: int = 480,
    force: bool = False,
) -> Row:
    """Render (or retrieve from cache) a blueprint bundle using Blender 4.5 or SVG fallback.

    Args:
        project_or_model: Supported aircraft project or model dict.
        style: ``"blueprint"`` (orthographic + Freestyle) or ``"cutaway"`` (half-section).
        view: ``"side"``, ``"section"``, or ``"iso"``.
        frame_id: Optional frame ID for ``"section"`` view focus.
        formats: Sequence of requested formats among ``("png", "svg", "glb", "blend")``.
        width: Output width in pixels.
        height: Output height in pixels.
        force: Bypass existing cache when True.

    Returns:
        Dictionary with ``available``, ``mode``, ``model_digest``, ``cached``,
        ``assets`` URL map, and ``fallback_svg`` (always populated on degradation).
    """
    t0 = time.perf_counter()
    if style not in ALLOWED_STYLES:
        style = "blueprint"
    if view not in ALLOWED_VIEWS:
        view = "side"
    req_formats = tuple(dict.fromkeys(fmt for fmt in formats if fmt in ALLOWED_FORMATS)) or ("png", "svg")
    w = max(320, min(3840, int(width)))
    h = max(240, min(2160, int(height)))

    ir = build_airframe_geometry_ir(project_or_model)
    digest = str(ir["model_digest"])
    slot = cache_slot_name(style, view, w, h, frame_id)
    out_dir = CACHE_ROOT / digest / slot

    blender_info = detect_blender()
    if not blender_info.get("available"):
        svg = render_ir_svg(ir, view=view, frame_id=frame_id, width=w, height=h)
        return {
            "available": False,
            "mode": "fallback_ir",
            "model_digest": digest,
            "cached": False,
            "style": style,
            "view": view,
            "width": w,
            "height": h,
            "assets": {},
            "fallback_svg": svg,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "message": blender_info.get("message") or "Blender 不可用，已降级为纯 Python 矢量蓝图",
        }

    lock = _get_cache_lock(f"{digest}/{slot}")
    with lock:
        marker_path = out_dir / COMPLETE_MARKER
        marker_ok = False
        if not force and out_dir.is_dir() and marker_path.is_file():
            try:
                marker_meta = json.loads(marker_path.read_text(encoding="utf-8"))
                marker_ok = (
                    marker_meta.get("renderer_version") == RENDERER_VERSION
                    and marker_meta.get("blender_version") == blender_info.get("version")
                )
            except (OSError, ValueError):
                marker_ok = False
        if marker_ok:
            if all(_is_valid_artifact(out_dir / FORMAT_FILES[fmt], fmt) for fmt in req_formats):
                assets = _asset_urls(digest, slot, out_dir, req_formats)
                return {
                    "available": True,
                    "mode": "blender",
                    "blender_version": blender_info.get("version"),
                    "model_digest": digest,
                    "cached": True,
                    "style": style,
                    "view": view,
                    "width": w,
                    "height": h,
                    "cache_dir": str(out_dir.relative_to(PROJECT_ROOT)).replace("\\", "/"),
                    "assets": assets,
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    "message": "命中渲染缓存",
                }

        out_dir.parent.mkdir(parents=True, exist_ok=True)
        stage_dir = out_dir.parent / f"{slot}.tmp.{uuid.uuid4().hex}"
        stage_dir.mkdir(parents=True, exist_ok=False)
        try:
            # Always write strict vector SVG alongside Blender output when requested.
            if "svg" in req_formats:
                svg_text = render_ir_svg(ir, view=view, frame_id=frame_id, width=w, height=h)
                (stage_dir / FORMAT_FILES["svg"]).write_text(svg_text, encoding="utf-8")

            blender_formats = [fmt for fmt in req_formats if fmt != "svg"]
            if blender_formats:
                with tempfile.TemporaryDirectory(prefix="tlc-blender-") as tmp_dir:
                    tmp_path = Path(tmp_dir)
                    ir_file = tmp_path / "ir.json"
                    opts_file = tmp_path / "opts.json"
                    ir_file.write_text(json.dumps(ir, ensure_ascii=False), encoding="utf-8")
                    opts_file.write_text(
                        json.dumps(
                            {
                                "style": style,
                                "view": view,
                                "frame_id": frame_id,
                                "width": w,
                                "height": h,
                                "formats": blender_formats,
                            },
                            ensure_ascii=False,
                        ),
                        encoding="utf-8",
                    )
                    cmd = [
                        str(blender_info["path"]),
                        "--background",
                        "--factory-startup",
                        "--python",
                        str(WORKER_PATH),
                        "--",
                        str(ir_file),
                        str(stage_dir),
                        str(opts_file),
                    ]
                    try:
                        proc = subprocess.run(
                            cmd,
                            capture_output=True,
                            text=True,
                            timeout=RENDER_TIMEOUT_S,
                            check=False,
                        )
                        invalid = [
                            FORMAT_FILES[fmt]
                            for fmt in blender_formats
                            if not _is_valid_artifact(stage_dir / FORMAT_FILES[fmt], fmt)
                        ]
                        if proc.returncode != 0 or invalid:
                            svg = render_ir_svg(ir, view=view, frame_id=frame_id, width=w, height=h)
                            tail = ((proc.stderr or proc.stdout or "").strip())[-400:]
                            return {
                                "available": False,
                                "mode": "fallback_ir",
                                "model_digest": digest,
                                "cached": False,
                                "style": style,
                                "view": view,
                                "width": w,
                                "height": h,
                                "assets": {},
                                "fallback_svg": svg,
                                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                                "message": f"Blender 渲染失败（exit {proc.returncode}，无效/缺失 {invalid}）：{tail}",
                            }
                    except (OSError, subprocess.SubprocessError) as exc:
                        svg = render_ir_svg(ir, view=view, frame_id=frame_id, width=w, height=h)
                        return {
                            "available": False,
                            "mode": "fallback_ir",
                            "model_digest": digest,
                            "cached": False,
                            "style": style,
                            "view": view,
                            "width": w,
                            "height": h,
                            "assets": {},
                            "fallback_svg": svg,
                            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                            "message": f"Blender 调用异常，已降级为矢量蓝图：{exc}",
                        }

            invalid_all = [FORMAT_FILES[fmt] for fmt in req_formats if not _is_valid_artifact(stage_dir / FORMAT_FILES[fmt], fmt)]
            if invalid_all:
                svg = render_ir_svg(ir, view=view, frame_id=frame_id, width=w, height=h)
                return {
                    "available": False,
                    "mode": "fallback_ir",
                    "model_digest": digest,
                    "cached": False,
                    "style": style,
                    "view": view,
                    "width": w,
                    "height": h,
                    "assets": {},
                    "fallback_svg": svg,
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    "message": f"渲染产物校验失败：{invalid_all}",
                }

            merged_formats = list(req_formats)
            if out_dir.exists() and (out_dir / COMPLETE_MARKER).is_file():
                for fmt, fname in FORMAT_FILES.items():
                    if fmt in req_formats:
                        continue
                    prev_file = out_dir / fname
                    if _is_valid_artifact(prev_file, fmt):
                        shutil.copy2(prev_file, stage_dir / fname)
                        merged_formats.append(fmt)

            (stage_dir / COMPLETE_MARKER).write_text(
                json.dumps(
                    {
                        "digest": digest,
                        "slot": slot,
                        "formats": merged_formats,
                        "frame_id": frame_id,
                        "renderer_version": RENDERER_VERSION,
                        "blender_version": blender_info.get("version"),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            _replace_dir_atomic(stage_dir, out_dir)
        finally:
            if stage_dir.exists():
                shutil.rmtree(stage_dir, ignore_errors=True)

        assets = _asset_urls(digest, slot, out_dir, req_formats)
        return {
            "available": True,
            "mode": "blender",
            "blender_version": blender_info.get("version"),
            "model_digest": digest,
            "cached": False,
            "style": style,
            "view": view,
            "width": w,
            "height": h,
            "cache_dir": str(out_dir.relative_to(PROJECT_ROOT)).replace("\\", "/"),
            "assets": assets,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "message": "Blender 渲染完成并已写入缓存",
        }


def resolve_cached_asset(digest: str, asset_name: str) -> tuple[Path, str] | None:
    """Strictly validate and resolve a cached blueprint asset path to prevent traversal."""
    if not _DIGEST_RE.match(digest):
        return None
    if "/" in asset_name or "\\" in asset_name or ".." in asset_name:
        return None
    if "__" not in asset_name:
        return None
    slot, fname = asset_name.rsplit("__", 1)
    if fname not in FORMAT_FILES.values():
        return None
    if not re.match(r"^(blueprint|cutaway)_(side|section|iso)(?:_[0-9a-zA-Z_-]{1,48})?_[0-9]{3,4}x[0-9]{3,4}$", slot):
        return None
    root = CACHE_ROOT.resolve()
    target = (root / digest / slot / fname).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return None
    if not (target.parent / COMPLETE_MARKER).is_file():
        return None
    if not target.is_file():
        return None
    mime_map = {
        ".png": "image/png",
        ".svg": "image/svg+xml; charset=utf-8",
        ".glb": "model/gltf-binary",
        ".blend": "application/octet-stream",
    }
    mime = mime_map.get(target.suffix.lower())
    if mime is None:
        return None
    return target, mime


def read_cached_asset(digest: str, asset_name: str) -> tuple[bytes, str] | None:
    """Read a cached blueprint asset atomically under the matching slot lock."""
    if not _DIGEST_RE.match(digest):
        return None
    if "/" in asset_name or "\\" in asset_name or ".." in asset_name or "__" not in asset_name:
        return None
    slot, _fname = asset_name.rsplit("__", 1)
    lock = _get_cache_lock(f"{digest}/{slot}")
    with lock:
        resolved = resolve_cached_asset(digest, asset_name)
        if resolved is None:
            return None
        target, mime = resolved
        try:
            return target.read_bytes(), mime
        except OSError:
            return None


def read_cached_slot_file(digest: str, slot: str, fmt: str) -> bytes | None:
    """Read a validated cached artifact for ``(digest, slot, fmt)`` under the slot lock."""
    fname = FORMAT_FILES.get(fmt)
    if not fname:
        return None
    result = read_cached_asset(digest, f"{slot}__{fname}")
    return result[0] if result is not None else None
