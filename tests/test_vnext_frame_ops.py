"""Tests for UUID-preserving frame insertion, deletion, renumbering, and REST endpoints."""

from __future__ import annotations

import json
import re
import unittest
from copy import deepcopy
from threading import Thread
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from temperature_load.domains.thermal_cabin.vnext import (
    delete_frames_and_renumber,
    derive_from_baseline,
    insert_frames_and_renumber,
    resolve_vnext_model,
)
from temperature_load.domains.thermal_cabin.vnext.adapter import AIRLINER, HANDOFF
from temperature_load.project_io import InputError
from temperature_load.server import _bind_server


class FrameOpsTests(unittest.TestCase):
    """Protect frame UUID stability, numeric shifting, FK safety, and length conservation."""

    def test_insert_shift_renumber_after_frame_15(self) -> None:
        """Inserting 2 frames after frame 15 yields labels 16/17 and shifts 16..26 -> 18..28."""
        project = derive_from_baseline(HANDOFF)
        orig_model = project["model"]
        orig_frames = {f["id"]: f for f in orig_model["frame_stations"]}
        orig_seg_b = deepcopy(orig_model["segments"][1])
        orig_report = resolve_vnext_model(orig_model)
        spacing_15 = orig_frames["frame-15"]["spacing_to_next_m"]

        updated, summary = insert_frames_and_renumber(
            orig_model, "frame-15", 2, mode="shift_renumber", section_mode="interpolate", scale_area="geometry_only"
        )
        self.assertTrue(summary["valid"], summary["diagnostics"])
        self.assertEqual(updated["revision"], orig_model["revision"] + 1)
        self.assertEqual(len(updated["frame_stations"]), len(orig_model["frame_stations"]) + 2)
        self.assertEqual(summary["inserted_labels"], ["16", "17"])
        self.assertAlmostEqual(summary["delta_length_m"], 2 * spacing_15)
        self.assertAlmostEqual(
            summary["new_length_m"] - summary["old_length_m"], 2 * spacing_15
        )
        for fid in summary["inserted_frame_ids"]:
            self.assertRegex(fid, r"^frame-[0-9a-f]{12}$")

        # Existing frame UUIDs never change.
        updated_by_id = {f["id"]: f for f in updated["frame_stations"]}
        for old_id in orig_frames:
            self.assertIn(old_id, updated_by_id)
        # Frames 16..26 shifted cleanly to 18..28.
        for n in range(16, 27):
            self.assertEqual(updated_by_id[f"frame-{n}"]["label"], str(n + 2))
        self.assertFalse(any(re.match(r"^15[a-z]", f["label"]) for f in updated["frame_stations"]))

        # Cross-span segment B stringer updated; explicit area untouched with warning.
        new_seg_b = updated["segments"][1]
        s_count = orig_seg_b["stringers"][0]["count"]
        self.assertEqual(new_seg_b["stringers"][0]["crossings"], orig_seg_b["stringers"][0]["crossings"] + s_count * 2)
        self.assertAlmostEqual(
            new_seg_b["stringers"][0]["total_length_m"],
            orig_seg_b["stringers"][0]["total_length_m"] + s_count * 2 * spacing_15,
        )
        self.assertEqual(new_seg_b["skin_area"]["value_m2"], orig_seg_b["skin_area"]["value_m2"])
        self.assertTrue(any("未自动缩放面积" in w for w in summary["warnings"]))
        self.assertEqual(resolve_vnext_model(orig_model)["resolved"]["length_m"], orig_report["resolved"]["length_m"])

    def test_insert_proportional_area_and_local_subdivide(self) -> None:
        """Proportional area scaling adds perimeter*delta_len; local_subdivide preserves length."""
        model = derive_from_baseline(HANDOFF)["model"]
        orig_area = model["segments"][1]["skin_area"]["value_m2"]
        updated, summary = insert_frames_and_renumber(
            model, "frame-15", 2, spacing_m=0.5, mode="shift_renumber", scale_area="proportional"
        )
        self.assertTrue(summary["valid"], summary["diagnostics"])
        self.assertAlmostEqual(summary["delta_length_m"], 1.0)
        self.assertGreater(updated["segments"][1]["skin_area"]["value_m2"], orig_area)
        self.assertEqual(summary["warnings"], [])

        sub_model, sub_summary = insert_frames_and_renumber(
            model, "frame-15", 2, mode="local_subdivide", section_mode="copy_prev"
        )
        self.assertTrue(sub_summary["valid"], sub_summary["diagnostics"])
        self.assertAlmostEqual(sub_summary["delta_length_m"], 0.0)
        self.assertAlmostEqual(sub_summary["new_length_m"], sub_summary["old_length_m"])
        self.assertEqual(
            sub_model["segments"][1]["stringers"][0]["crossings"],
            model["segments"][1]["stringers"][0]["crossings"] + model["segments"][1]["stringers"][0]["count"] * 2,
        )

    def test_insert_shifts_suffixed_labels_and_keeps_non_numeric(self) -> None:
        """Suffixed labels like 5a shift to 7a while non-numeric labels remain untouched."""
        model = derive_from_baseline(AIRLINER)["model"]
        frames = model["frame_stations"]
        idx_5 = next(i for i, f in enumerate(frames) if f["label"] == "5")
        idx_5a = next(i for i, f in enumerate(frames) if f["label"] == "5a")
        frames[-1]["label"] = "TAIL-END"
        updated, summary = insert_frames_and_renumber(model, frames[idx_5]["id"], 2)
        self.assertTrue(summary["valid"], summary["diagnostics"])
        by_id = {f["id"]: f for f in updated["frame_stations"]}
        self.assertEqual(by_id[frames[idx_5a]["id"]]["label"], "7a")
        self.assertEqual(by_id[frames[-1]["id"]]["label"], "TAIL-END")

    def test_delete_roundtrip_and_fk_rejection(self) -> None:
        """Deleting newly inserted frames restores labels; referenced frames are rejected."""
        model = derive_from_baseline(HANDOFF)["model"]
        orig_labels = [f["label"] for f in model["frame_stations"]]
        orig_crossings = model["segments"][1]["stringers"][0]["crossings"]
        orig_len = resolve_vnext_model(model)["resolved"]["length_m"]

        inserted, ins_sum = insert_frames_and_renumber(model, "frame-15", 2, spacing_m=0.5)
        # Merge spacing preserves length after insert.
        deleted_merge, del_sum = delete_frames_and_renumber(
            inserted, ins_sum["inserted_frame_ids"], merge_spacing=True
        )
        self.assertTrue(del_sum["valid"], del_sum["diagnostics"])
        self.assertAlmostEqual(del_sum["new_length_m"], ins_sum["new_length_m"])
        self.assertEqual([f["label"] for f in deleted_merge["frame_stations"]], orig_labels)
        self.assertEqual(deleted_merge["segments"][1]["stringers"][0]["crossings"], orig_crossings)

        # Without merge_spacing, length returns to original.
        _, del_nomerge = delete_frames_and_renumber(
            inserted, ins_sum["inserted_frame_ids"], merge_spacing=False
        )
        self.assertAlmostEqual(del_nomerge["new_length_m"], orig_len)

        # Reject deletion of frame referenced by segment, partition, and airframe_envelope.
        with self.assertRaisesRegex(InputError, "segments"):
            delete_frames_and_renumber(model, ["frame-16"])
        with self.assertRaisesRegex(InputError, "partitions"):
            delete_frames_and_renumber(model, ["frame-4"])

        model_env = deepcopy(model)
        model_env["airframe_envelope"] = {"vertical_tail_ref": {"frame_id": "frame-25"}}
        with self.assertRaisesRegex(InputError, "airframe_envelope"):
            delete_frames_and_renumber(model_env, ["frame-25"])

        # Reject deletion leaving fewer than 2 frames.
        tiny = deepcopy(model)
        tiny["frame_stations"] = tiny["frame_stations"][:2]
        tiny["segments"] = []
        tiny["partitions"] = []
        with self.assertRaisesRegex(InputError, "至少需要保留两道隔框"):
            delete_frames_and_renumber(tiny, [tiny["frame_stations"][0]["id"]])

    def test_delete_syncs_custom_frame_groups(self) -> None:
        """Deleting frames shrinks custom frame_groups to surviving spans and drops empty ones."""
        model = derive_from_baseline(HANDOFF)["model"]
        inserted, ins_sum = insert_frames_and_renumber(model, "frame-12", 3, spacing_m=0.5)
        f_a, f_b, f_c = ins_sum["inserted_frame_ids"]
        inserted["frame_groups"] = [
            {"id": "grp-shrink-start", "label": "前段自定义组", "start_frame_id": f_a, "end_frame_id": f_c},
            {"id": "grp-empty", "label": "单框组", "start_frame_id": f_a, "end_frame_id": f_a},
            {"id": "grp-span-with-anchor", "label": "含边界框组", "start_frame_id": "frame-12", "end_frame_id": f_c},
        ]

        # Deleting f_a must not be blocked by frame_groups: grp-shrink-start shrinks to [f_b, f_c],
        # grp-empty is removed, and grp-span-with-anchor keeps [frame-12, f_c].
        after_first, sum1 = delete_frames_and_renumber(inserted, [f_a])
        self.assertTrue(sum1["valid"], sum1["diagnostics"])
        by_id_1 = {g["id"]: g for g in after_first["frame_groups"]}
        self.assertEqual(set(by_id_1), {"grp-shrink-start", "grp-span-with-anchor"})
        self.assertEqual(by_id_1["grp-shrink-start"]["start_frame_id"], f_b)
        self.assertEqual(by_id_1["grp-shrink-start"]["end_frame_id"], f_c)
        self.assertEqual(by_id_1["grp-shrink-start"]["label"], "前段自定义组")
        self.assertEqual(by_id_1["grp-span-with-anchor"]["start_frame_id"], "frame-12")
        self.assertEqual(by_id_1["grp-span-with-anchor"]["end_frame_id"], f_c)

        # Deleting f_b and f_c removes grp-shrink-start completely and shrinks grp-span-with-anchor to [frame-12, frame-12].
        after_second, sum2 = delete_frames_and_renumber(after_first, [f_b, f_c])
        self.assertTrue(sum2["valid"], sum2["diagnostics"])
        self.assertEqual(len(after_second["frame_groups"]), 1)
        self.assertEqual(after_second["frame_groups"][0]["id"], "grp-span-with-anchor")
        self.assertEqual(after_second["frame_groups"][0]["start_frame_id"], "frame-12")
        self.assertEqual(after_second["frame_groups"][0]["end_frame_id"], "frame-12")

    def test_http_insert_and_delete(self) -> None:
        """REST routes insert/delete return 200 on success and 422 on FK conflicts."""
        with _bind_server(0) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def post(route: str, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
                req = Request(
                    f"http://127.0.0.1:{server.server_port}/api/{route}",
                    json.dumps(payload).encode("utf-8"),
                    {"Content-Type": "application/json"},
                )
                try:
                    with urlopen(req, timeout=20) as resp:
                        return resp.status, json.load(resp)
                except HTTPError as err:
                    return err.code, json.load(err)

            try:
                project = derive_from_baseline(HANDOFF)
                code, ins = post("aircraft/frames/insert", {
                    "project": project, "after_frame_id": "frame-15", "count": 2,
                })
                self.assertEqual(code, 200)
                self.assertTrue(ins["resolution"]["valid"])
                self.assertEqual(ins["summary"]["inserted_labels"], ["16", "17"])

                code_del, d_res = post("aircraft/frames/delete", {
                    "project": ins["project"], "frame_ids": ins["summary"]["inserted_frame_ids"],
                })
                self.assertEqual(code_del, 200)
                self.assertTrue(d_res["resolution"]["valid"])

                code_fk, err_fk = post("aircraft/frames/delete", {
                    "project": project, "frame_ids": ["frame-4"],
                })
                self.assertEqual(code_fk, 422)
                self.assertIn("error", err_fk)
            finally:
                server.shutdown()
                worker.join()
