"""Verify project-local data/library/ persistence, REST CRUD, path safety, and native vnext-1 baselines."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from threading import Thread
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from temperature_load.domains.thermal_cabin.vnext import derive_from_baseline, resolve_vnext_model
from temperature_load.library_store import LibraryStore, validate_record_id
from temperature_load.project_io import InputError
from temperature_load.server import _bind_server


def _http_json(url: str, method: str = "GET", body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
    """Send a loopback JSON HTTP request and return (status_code, decoded_json)."""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


class LibraryStoreUnitTests(unittest.TestCase):
    """Exercise atomic persistence, lineage metadata, and path-traversal hardening."""

    def test_id_validation_rejects_traversal(self) -> None:
        """Block relative paths, slashes, and null bytes before touching the filesystem."""
        for bad in ("", "..", "../escape", "a/b", "a\\b", ".hidden", "bad id", "a..b"):
            with self.subTest(bad=bad):
                with self.assertRaises(InputError):
                    validate_record_id(bad)
        self.assertEqual(validate_record_id("user-ac_01.v2"), "user-ac_01.v2")

    def test_aircraft_and_scenarios_roundtrip(self) -> None:
        """Persist derived aircraft lineage and reusable scenario packs across store reloads."""
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir) / "data" / "library"
            store = LibraryStore(root)
            proj = derive_from_baseline("handoff-cabin-20261220", name="座舱结构基准机 绝热层65mm")
            saved = store.save_aircraft({
                "name": "座舱结构基准机 绝热层65mm",
                "parent_id": "handoff-cabin-20261220",
                "parent_name": "座舱结构基准机",
                "base_revision": 1,
                "revision": 1,
                "change_summary": "壁面绝热层 50.8 -> 65 mm",
                "project": proj,
            })
            self.assertTrue((root / "aircraft" / f"{saved['id']}.json").is_file())
            self.assertEqual(saved["parent_id"], "handoff-cabin-20261220")
            self.assertEqual(saved["change_summary"], "壁面绝热层 50.8 -> 65 mm")

            # Re-instantiate store from disk to verify persistence across process restarts
            reloaded = LibraryStore(root)
            listed = reloaded.list_aircraft()
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["id"], saved["id"])
            self.assertEqual(listed[0]["project"]["model"]["model_version"], "vnext-1")

            # Update revision v1 -> v2
            updated = reloaded.save_aircraft({
                "name": "座舱结构基准机 绝热层70mm",
                "revision": 2,
                "change_summary": "壁面绝热层 50.8 -> 70 mm",
                "project": proj,
            }, record_id=saved["id"])
            self.assertEqual(updated["revision"], 2)
            self.assertEqual(updated["parent_id"], "handoff-cabin-20261220")

            # Reusable scenario pack persistence
            pack = reloaded.save_scenario_pack({
                "name": "极寒与高温组合包",
                "domain_id": "thermal_cabin",
                "scenarios": [{"id": "cold-1", "label": "极寒巡航", "mode": "flight", "altitude_m": 10000, "mach": 0.78, "ambient_c": -55.0, "cabin_c": 24.0}],
            })
            self.assertTrue((root / "scenarios" / f"{pack['id']}.json").is_file())
            self.assertEqual(len(LibraryStore(root).list_scenarios()), 1)

            # Delete both
            self.assertTrue(reloaded.delete_aircraft(saved["id"]))
            self.assertFalse(reloaded.delete_aircraft(saved["id"]))
            self.assertTrue(reloaded.delete_scenario_pack(pack["id"]))
            self.assertEqual(reloaded.list_aircraft(), [])
            self.assertEqual(reloaded.list_scenarios(), [])


class LibraryHttpApiTests(unittest.TestCase):
    """Verify loopback REST endpoints for /api/library/* and /api/aircraft/baselines-vnext."""

    def test_http_crud_and_baselines_vnext(self) -> None:
        """Serve all 5 built-in baselines natively in vnext-1 and persist CRUD edits on disk."""
        with tempfile.TemporaryDirectory() as tmpdir:
            server = _bind_server(0)
            server.library_root = Path(tmpdir) / "library"
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}"
            try:
                # 1. Native vnext-1 baselines endpoint
                code, payload = _http_json(f"{base}/api/aircraft/baselines-vnext")
                self.assertEqual(code, 200)
                baselines = payload["baselines"]
                self.assertEqual(
                    [b["id"] for b in baselines],
                    [
                        "handoff-cabin-20261220",
                        "preset:airliner-78",
                        "preset:bizjet-4zone",
                        "preset:supersonic-demo",
                        "preset:widebody-280",
                    ],
                )
                for item in baselines:
                    self.assertTrue(item["is_builtin"])
                    model = item["project"]["model"]
                    self.assertEqual(model["model_version"], "vnext-1")
                    report = resolve_vnext_model(model)
                    self.assertTrue(report["valid"], f"{item['id']} invalid: {report['diagnostics']}")

                # 2. Create -> Read -> Update -> Delete aircraft via REST
                sample_proj = baselines[0]["project"]
                code, created = _http_json(f"{base}/api/library/aircraft", "POST", {
                    "name": "基准机衍生试验型",
                    "parent_id": "handoff-cabin-20261220",
                    "parent_name": "座舱结构基准机",
                    "change_summary": "+2 隔框",
                    "project": sample_proj,
                })
                self.assertEqual(code, 201)
                ac_id = created["id"]

                code, listing = _http_json(f"{base}/api/library/aircraft")
                self.assertEqual(code, 200)
                self.assertEqual(listing["count"], 1)
                self.assertEqual(listing["items"][0]["id"], ac_id)

                code, updated = _http_json(f"{base}/api/library/aircraft/{ac_id}", "PUT", {
                    "name": "基准机衍生试验型 Rev2",
                    "revision": 2,
                    "change_summary": "+2 隔框、绝热层 65mm",
                    "project": sample_proj,
                })
                self.assertEqual(code, 200)
                self.assertEqual(updated["revision"], 2)

                # Traversal blocked with 422
                code, _ = _http_json(f"{base}/api/library/aircraft/..%2Fescape", "DELETE")
                self.assertIn(code, (404, 422))

                code, deleted = _http_json(f"{base}/api/library/aircraft/{ac_id}", "DELETE")
                self.assertEqual(code, 200)
                self.assertEqual(deleted["deleted"], ac_id)

                # 3. Scenario pack REST CRUD
                code, pack = _http_json(f"{base}/api/library/scenarios", "POST", {
                    "name": "自定义巡航包线",
                    "domain_id": "thermal_cabin",
                    "scenarios": [{"id": "c1", "label": "巡航 11km", "mode": "flight", "altitude_m": 11000, "mach": 0.82, "ambient_c": -56.5, "cabin_c": 24.0}],
                })
                self.assertEqual(code, 201)
                code, packs = _http_json(f"{base}/api/library/scenarios")
                self.assertEqual(code, 200)
                self.assertEqual(packs["count"], 1)
                code, _ = _http_json(f"{base}/api/library/scenarios/{pack['id']}", "DELETE")
                self.assertEqual(code, 200)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
