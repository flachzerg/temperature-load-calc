"""Project-local disk persistence for user aircraft variants and reusable scenario packs.

Stores JSON records under ``<repo>/data/library/`` (or ``TEMPERATURE_LOAD_LIBRARY_DIR``)
using atomic same-directory temp-file replacement so edits survive browser refresh and
server restarts without touching OS user directories on C:.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from .project_io import InputError

Row = dict[str, Any]

DEFAULT_LIBRARY_ROOT = Path(__file__).resolve().parent.parent / "data" / "library"
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
_VALID_KINDS = ("aircraft", "scenarios")


def resolve_library_root(root: Path | str | None = None) -> Path:
    """Resolve the active library root directory, honoring explicit overrides and env vars."""
    if root is not None:
        return Path(root).resolve()
    env_dir = os.environ.get("TEMPERATURE_LOAD_LIBRARY_DIR", "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    return DEFAULT_LIBRARY_ROOT.resolve()


def _utc_now() -> str:
    """Return an ISO-8601 UTC timestamp string."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_record_id(record_id: Any) -> str:
    """Reject empty, non-string, or path-traversing identifiers."""
    if not isinstance(record_id, str) or not _SAFE_ID_RE.match(record_id) or ".." in record_id:
        raise InputError(f"非法的库记录标识: {record_id!r}")
    return record_id


def _clean_text(value: Any, fallback: str = "") -> str:
    """Return a trimmed single-line display string without middle-dot separators."""
    if value is None:
        return fallback
    text = str(value).replace("\u00b7", " ").strip()
    return text or fallback


def _write_json_atomic(path: Path, payload: Row) -> None:
    """Write UTF-8 JSON to a sibling temporary file and atomically replace target."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{uuid4().hex}.tmp"
    content = json.dumps(payload, allow_nan=False, ensure_ascii=False, indent=2) + "\n"
    try:
        tmp_path.write_text(content, encoding="utf-8")
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


class LibraryStore:
    """Manage local JSON collections for persisted user aircraft and scenario packs."""

    def __init__(self, root: Path | str | None = None) -> None:
        """Bind the store to one project-local directory without creating files until needed."""
        self.root = resolve_library_root(root)

    def _collection_dir(self, kind: str) -> Path:
        """Return the validated collection subdirectory path."""
        if kind not in _VALID_KINDS:
            raise InputError(f"未知的库分类: {kind!r}")
        return self.root / kind

    def _record_path(self, kind: str, record_id: str) -> Path:
        """Resolve one record file path and verify containment inside its collection directory."""
        safe_id = validate_record_id(record_id)
        base = self._collection_dir(kind).resolve()
        candidate = (base / f"{safe_id}.json").resolve()
        if candidate.parent != base:
            raise InputError(f"非法的库记录路径: {record_id!r}")
        return candidate

    def _read_all(self, kind: str) -> list[Row]:
        """Load every readable JSON record in a collection sorted by updated_at descending."""
        directory = self._collection_dir(kind)
        if not directory.is_dir():
            return []
        items: list[Row] = []
        for entry in sorted(directory.glob("*.json")):
            if entry.name.startswith("."):
                continue
            try:
                data = json.loads(entry.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError, ValueError):
                continue
            if isinstance(data, dict) and isinstance(data.get("id"), str):
                items.append(data)
        items.sort(key=lambda row: str(row.get("updated_at", "")), reverse=True)
        return items

    def list_aircraft(self) -> list[Row]:
        """Return all persisted user aircraft and derived variants."""
        return self._read_all("aircraft")

    def get_aircraft(self, record_id: str) -> Row | None:
        """Read a single persisted aircraft record or return None when absent."""
        path = self._record_path("aircraft", record_id)
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError) as cause:
            raise InputError(f"读取机型记录失败: {cause}") from cause
        return data if isinstance(data, dict) else None

    def save_aircraft(
        self,
        payload: Row,
        *,
        record_id: str | None = None,
        require_existing: bool = False,
    ) -> Row:
        """Validate and atomically persist a user aircraft or derived variant."""
        if not isinstance(payload, dict):
            raise InputError("请提供机型保存对象")
        project = payload.get("project")
        if not isinstance(project, dict):
            raise InputError("机型记录缺少有效的 project 对象")

        if record_id is not None:
            safe_id = validate_record_id(record_id)
        elif payload.get("id"):
            safe_id = validate_record_id(payload["id"])
        else:
            safe_id = f"user-{uuid4().hex[:12]}"

        existing = self.get_aircraft(safe_id)
        if require_existing and existing is None:
            raise KeyError(safe_id)

        model = project.get("model") if isinstance(project.get("model"), dict) else {}
        name = _clean_text(
            payload.get("name") or model.get("name") or project.get("name") or (existing or {}).get("name"),
            "自定义机型",
        )
        domain_id = str(payload.get("domain_id") or project.get("domain_id") or "thermal_cabin")
        raw_parent = payload["parent_id"] if "parent_id" in payload else (existing or {}).get("parent_id")
        parent_id = str(raw_parent).strip() if isinstance(raw_parent, str) and raw_parent.strip() else None
        raw_parent_name = payload["parent_name"] if "parent_name" in payload else (existing or {}).get("parent_name")
        parent_name = _clean_text(raw_parent_name, "") if parent_id else None

        raw_rev = payload.get("revision") or model.get("revision") or ((existing or {}).get("revision", 0) + 1)
        revision = int(raw_rev) if isinstance(raw_rev, int) and not isinstance(raw_rev, bool) and raw_rev > 0 else 1
        raw_base_rev = payload.get("base_revision")
        if raw_base_rev is None:
            base_revision = (existing or {}).get("base_revision", 1)
        else:
            base_revision = int(raw_base_rev) if isinstance(raw_base_rev, int) and not isinstance(raw_base_rev, bool) else 1

        change_summary = _clean_text(
            payload["change_summary"] if "change_summary" in payload else (existing or {}).get("change_summary"),
            "",
        )
        now = _utc_now()
        stored_project = json.loads(json.dumps(project, allow_nan=False))
        if isinstance(stored_project.get("model"), dict):
            stored_project["model"]["name"] = name
            if stored_project["model"].get("model_version") == "vnext-1":
                stored_project["model"]["revision"] = revision

        record: Row = {
            "id": safe_id,
            "name": name,
            "domain_id": domain_id,
            "parent_id": parent_id,
            "parent_name": parent_name or None,
            "base_revision": base_revision,
            "revision": revision,
            "change_summary": change_summary,
            "created_at": str((existing or {}).get("created_at") or now),
            "updated_at": now,
            "project": stored_project,
        }
        _write_json_atomic(self._record_path("aircraft", safe_id), record)
        return record

    def delete_aircraft(self, record_id: str) -> bool:
        """Delete one persisted aircraft JSON file; return False when absent."""
        path = self._record_path("aircraft", record_id)
        if not path.is_file():
            return False
        path.unlink()
        return True

    def list_scenarios(self) -> list[Row]:
        """Return all persisted reusable scenario packs."""
        return self._read_all("scenarios")

    def get_scenario_pack(self, record_id: str) -> Row | None:
        """Read one persisted scenario pack or return None when absent."""
        path = self._record_path("scenarios", record_id)
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError) as cause:
            raise InputError(f"读取工况包记录失败: {cause}") from cause
        return data if isinstance(data, dict) else None

    def save_scenario_pack(
        self,
        payload: Row,
        *,
        record_id: str | None = None,
        require_existing: bool = False,
    ) -> Row:
        """Validate and atomically persist a reusable domain-tagged scenario pack."""
        if not isinstance(payload, dict):
            raise InputError("请提供工况包对象")
        scenarios = payload.get("scenarios")
        if not isinstance(scenarios, list) or not scenarios:
            raise InputError("工况包至少需要包含一条工况")

        if record_id is not None:
            safe_id = validate_record_id(record_id)
        elif payload.get("id"):
            safe_id = validate_record_id(payload["id"])
        else:
            safe_id = f"pack-{uuid4().hex[:12]}"

        existing = self.get_scenario_pack(safe_id)
        if require_existing and existing is None:
            raise KeyError(safe_id)

        name = _clean_text(payload.get("name") or (existing or {}).get("name"), "自定义工况包")
        domain_id = str(payload.get("domain_id") or (existing or {}).get("domain_id") or "thermal_cabin")
        source_aircraft_id = payload.get("source_aircraft_id")
        if source_aircraft_id is None and existing is not None:
            source_aircraft_id = existing.get("source_aircraft_id")
        now = _utc_now()
        record: Row = {
            "id": safe_id,
            "name": name,
            "domain_id": domain_id,
            "source_aircraft_id": str(source_aircraft_id) if source_aircraft_id else None,
            "created_at": str((existing or {}).get("created_at") or now),
            "updated_at": now,
            "scenarios": json.loads(json.dumps(scenarios, allow_nan=False)),
        }
        _write_json_atomic(self._record_path("scenarios", safe_id), record)
        return record

    def delete_scenario_pack(self, record_id: str) -> bool:
        """Delete one persisted scenario pack JSON file; return False when absent."""
        path = self._record_path("scenarios", record_id)
        if not path.is_file():
            return False
        path.unlink()
        return True
