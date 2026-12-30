"""Tests for Blender 4.5 headless rendering, digest caching, SVG degradation, and HTTP endpoints."""

from __future__ import annotations

import http.client
import json
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from temperature_load.blueprint import detect_blender, render_airframe_blueprint
from temperature_load.blueprint.blender_generator import CACHE_ROOT, PROJECT_ROOT, resolve_cached_asset
from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline
from temperature_load.server import _bind_server


class BlenderPipelineTests(unittest.TestCase):
    """Verify live Blender 4.5 output, cache hits, graceful fallback, and HTTP security."""

    @classmethod
    def setUpClass(cls) -> None:
        """Prepare a representative vnext-1 project once for rendering and API checks."""
        cls.project = derive_from_baseline("handoff-cabin-20261220")
        cls.blender = detect_blender(refresh=True)

    def setUp(self) -> None:
        """Start an isolated loopback HTTP server."""
        self.server = _bind_server(0)
        self.server.workflow_plugins = []
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        """Stop the loopback HTTP server."""
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def _get(self, path: str) -> tuple[int, bytes, str]:
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        conn.request("GET", path)
        resp = conn.getresponse()
        data = resp.read()
        ctype = resp.getheader("Content-Type", "")
        conn.close()
        return resp.status, data, ctype

    def _post_json(self, path: str, payload: dict) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        conn.request("POST", path, body=body, headers={"Content-Type": "application/json"})
        resp = conn.getresponse()
        data = resp.read()
        conn.close()
        return resp.status, json.loads(data.decode("utf-8"))

    def test_capabilities_and_geometry_ir_endpoints(self) -> None:
        """Expose Blender detection and normalized IR over HTTP."""
        status, raw, _ = self._get("/api/system/capabilities")
        self.assertEqual(status, 200)
        caps = json.loads(raw.decode("utf-8"))
        self.assertIn("blender", caps)
        self.assertIn("available", caps["blender"])

        status, ir = self._post_json("/api/aircraft/geometry-ir", {"project": self.project})
        self.assertEqual(status, 200)
        self.assertEqual(ir["schema_version"], "airframe-ir-1")
        self.assertEqual(len(ir["stations"]), 23)
        self.assertRegex(ir["model_digest"], r"^[0-9a-f]{16}$")

    def test_graceful_degradation_when_blender_missing(self) -> None:
        """Return HTTP 200 fallback_ir with valid SVG when Blender is unavailable."""
        missing = {"available": False, "path": None, "version": None, "message": "Blender missing (simulated)"}
        with patch("temperature_load.blueprint.blender_generator.detect_blender", return_value=missing):
            status, payload = self._post_json(
                "/api/aircraft/blueprint-render",
                {"project": self.project, "style": "blueprint", "view": "side", "formats": ["png", "svg"]},
            )
        self.assertEqual(status, 200)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["mode"], "fallback_ir")
        self.assertRegex(payload["model_digest"], r"^[0-9a-f]{16}$")
        self.assertIn("<svg", payload["fallback_svg"])

    def test_asset_path_traversal_is_blocked(self) -> None:
        """Strictly reject non-hex digests, traversal sequences, and unlisted filenames."""
        for bad_digest, bad_file in (
            ("not-a-hex-digest", "blueprint_side_1280x480__render.png"),
            ("0123456789abcdef", "../secret.txt"),
            ("0123456789abcdef", "..\\secret.txt"),
            ("0123456789abcdef", "blueprint_side_1280x480__ir.json"),
            ("0123456789abcdef", "badslot__render.png"),
        ):
            with self.subTest(digest=bad_digest, file=bad_file):
                self.assertIsNone(resolve_cached_asset(bad_digest, bad_file))

        for bad_path in (
            "/api/aircraft/blueprint-asset/invalid/blueprint_side_1280x480__render.png",
            "/api/aircraft/blueprint-asset/0123456789abcdef/..%2fsecret.txt",
            "/api/aircraft/blueprint-asset/0123456789abcdef/a/b/c",
            "/api/aircraft/blueprint-asset/0123456789abcdef/blueprint_side_1280x480__secret.exe",
        ):
            with self.subTest(path=bad_path):
                status, _, _ = self._get(bad_path)
                self.assertIn(status, (400, 404))

    def test_live_blender_render_and_cache_hit(self) -> None:
        """Render blueprint + cutaway via local Blender 4.5, verify assets, and hit cache."""
        if not self.blender.get("available"):
            self.skipTest("Blender 4.5 is not installed in this environment")

        cold = render_airframe_blueprint(
            self.project,
            style="blueprint",
            view="side",
            formats=("png", "svg", "glb", "blend"),
            width=960,
            height=360,
            force=True,
        )
        self.assertTrue(cold["available"], cold.get("message"))
        self.assertEqual(cold["mode"], "blender")
        self.assertFalse(cold["cached"])
        digest = cold["model_digest"]
        cache_dir = CACHE_ROOT / digest / "blueprint_side_960x360"
        self.assertTrue(cache_dir.is_dir())
        for fmt, fname in (("png", "render.png"), ("svg", "render.svg"), ("glb", "model.glb"), ("blend", "model.blend")):
            fpath = cache_dir / fname
            self.assertTrue(fpath.is_file(), fname)
            self.assertGreater(fpath.stat().st_size, 100, fname)
            self.assertIn(fmt, cold["assets"])

        # Confirm PNG magic header and HTTP asset serving.
        png_bytes = (cache_dir / "render.png").read_bytes()
        self.assertEqual(png_bytes[:8], b"\x89PNG\r\n\x1a\n")
        status, served, ctype = self._get(cold["assets"]["png"])
        self.assertEqual(status, 200)
        self.assertEqual(ctype, "image/png")
        self.assertEqual(served, png_bytes)

        # Second request must hit cache directly without spawning Blender.
        warm = render_airframe_blueprint(
            self.project,
            style="blueprint",
            view="side",
            formats=("png", "svg", "glb", "blend"),
            width=960,
            height=360,
        )
        self.assertTrue(warm["cached"])
        self.assertEqual(warm["model_digest"], digest)

        # Verify cutaway half-section PNG render as well.
        cutaway = render_airframe_blueprint(
            self.project,
            style="cutaway",
            view="iso",
            formats=("png",),
            width=800,
            height=450,
            force=True,
        )
        self.assertTrue(cutaway["available"], cutaway.get("message"))
        cut_path = PROJECT_ROOT / cutaway["cache_dir"] / "render.png"
        self.assertTrue(cut_path.is_file())
        self.assertGreater(cut_path.stat().st_size, 500)

    def test_renderer_version_invalidation_and_locked_asset_readers(self) -> None:
        """P1-11 & P1-14: Stale renderer_version invalidates cache; locked readers serve bytes safely."""
        import json
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        from temperature_load.blueprint.blender_generator import (
            COMPLETE_MARKER,
            RENDERER_VERSION,
            build_airframe_geometry_ir,
            cache_slot_name,
            read_cached_asset,
            read_cached_slot_file,
        )

        ir = build_airframe_geometry_ir(self.project)
        digest = str(ir["model_digest"])
        slot = cache_slot_name("blueprint", "side", 640, 240, None)
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            slot_dir = root / digest / slot
            slot_dir.mkdir(parents=True)
            png_bytes = (
                b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x02\x80\x00\x00\x00\xf0"
                b"\x08\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00IEND\xaeB`\x82"
            )
            (slot_dir / "render.png").write_bytes(png_bytes)

            fake_blender = {"available": True, "path": "blender", "version": "4.5.0", "message": "ok"}

            with (
                mock.patch("temperature_load.blueprint.blender_generator.CACHE_ROOT", root),
                mock.patch("temperature_load.blueprint.blender_generator.PROJECT_ROOT", root),
                mock.patch("temperature_load.blueprint.blender_generator.detect_blender", return_value=fake_blender),
            ):
                # Matching renderer_version + blender_version hits cache without spawning subprocess.
                (slot_dir / COMPLETE_MARKER).write_text(
                    json.dumps({"renderer_version": RENDERER_VERSION, "blender_version": "4.5.0"}),
                    encoding="utf-8",
                )
                with mock.patch("temperature_load.blueprint.blender_generator.subprocess.run") as run_mock:
                    warm = render_airframe_blueprint(self.project, style="blueprint", view="side", formats=("png",), width=640, height=240)
                    self.assertTrue(warm["cached"])
                    run_mock.assert_not_called()

                # Stale renderer_version or different blender_version MUST bypass cache and invoke Blender.
                for stale_marker in (
                    {"renderer_version": "v0-stale", "blender_version": "4.5.0"},
                    {"renderer_version": RENDERER_VERSION, "blender_version": "4.4.0"},
                ):
                    (slot_dir / COMPLETE_MARKER).write_text(json.dumps(stale_marker), encoding="utf-8")
                    with mock.patch(
                        "temperature_load.blueprint.blender_generator.subprocess.run",
                        side_effect=RuntimeError("triggered_rerender"),
                    ) as run_mock:
                        with self.assertRaisesRegex(RuntimeError, "triggered_rerender"):
                            render_airframe_blueprint(self.project, style="blueprint", view="side", formats=("png",), width=640, height=240)
                        run_mock.assert_called_once()

                # Locked concurrent readers all observe exact PNG bytes.
                with ThreadPoolExecutor(max_workers=4) as pool:
                    futs = [
                        pool.submit(read_cached_asset, digest, f"{slot}__render.png")
                        for _ in range(8)
                    ]
                    for fut in futs:
                        raw, ctype = fut.result()
                        self.assertEqual(raw, png_bytes)
                        self.assertEqual(ctype, "image/png")
                self.assertEqual(read_cached_slot_file(digest, slot, "png"), png_bytes)
                # Invalid digest / traversal cleanly return None (HTTP 404).
                self.assertIsNone(read_cached_asset("not-hex", f"{slot}__render.png"))
                self.assertIsNone(read_cached_asset(digest, f"{slot}__../secret.png"))


if __name__ == "__main__":
    unittest.main()
