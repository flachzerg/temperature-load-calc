/**
 * Unit, SSR, virtualization, structural-panel, domain-neutrality, in-memory Vite bundle,
 * and static design-system compliance tests for Wave 2 Track A (`AircraftDesignDock`).
 */

import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build, createServer} from "vite";

import {
  blankProject,
  deleteFrameShift,
  exportProject,
  insertFramesShift,
  makeRow,
  previewDeleteFrameShift,
  previewInsertFramesShift,
  put,
  recomputeSegmentStringers,
  stations,
} from "../editor/editorModel.js";
import {computeVirtualWindow, DEFAULT_VIRTUAL_THRESHOLD} from "./useVirtualRows.js";

const designDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(designDir, "../../../..");
const floorSvgPath = resolve(designDir, "../layers/FloorSectionSVG.jsx");

const viteConfig = {
  root: frontendRoot,
  configFile: false,
  logLevel: "error",
  resolve: {
    alias: {
      "@": resolve(frontendRoot, "src"),
      "@thermal-core": resolve(frontendRoot, "../packages/thermal-core/src/index.ts"),
    },
  },
  optimizeDeps: {noDiscovery: true, include: []},
};

/** Build a fully dimensioned vnext-1 test aircraft with configurable frame count and domain. */
function buildFixture({frameCount = 26, domainId = "thermal_cabin", floorMethod = "handoff_wingbox"} = {}) {
  const project = blankProject();
  project.domain_id = domainId;
  const m = project.model;
  m.name = domainId === "equipment_bay" ? "电子设备舱样机" : "支线双发客机";
  m.revision = 4;
  m.reference_datum_m = 2.0;

  const al = {
    id: "mat-al",
    name: "7075 铝合金",
    conductivity_w_m_k: 130,
    kind: "metal",
    density_kg_m3: 2810,
    specific_heat_j_kg_k: 960,
    emissivity_ir: 0.84,
    solar_absorptivity: 0.2,
  };
  m.materials = [al];
  m.zones = [
    {id: "zone-main", name: domainId === "equipment_bay" ? "主设备区" : "主客舱", default_temp_c: 24, group: "main"},
    {id: "zone-aft", name: domainId === "equipment_bay" ? "后设备区" : "后货舱", default_temp_c: 15, group: "aft"},
  ];

  m.airframe_envelope = {
    layout_class: "jet",
    cross_section_default: "double_bubble",
    tail_config: "t-tail",
    nose_section: {enabled: true, length_m: 1.8, profile: "ogive"},
    tail_section: {enabled: true, length_m: 3.1, upsweep_deg: 11},
    vertical_tail_ref: {enabled: true, height_m: 3.0},
  };

  m.frame_stations = stations([], frameCount, 0.5).map((f, i) => ({
    ...f,
    label: String(i + 1),
    material_id: al.id,
    height_m: 0.02 + (i % 3) * 0.002,
    thickness_m: 0.002,
    perimeter_m: 6.0 + (i / Math.max(1, frameCount)) * 1.2,
    root_width_m: 0.012,
    perimeter_factor: 1,
    station_role: i === 0 ? "pressure_bulkhead_fwd" : i === frameCount - 1 ? "pressure_bulkhead_aft" : "normal",
  }));

  m.stringer_stations = [
    {
      ...makeRow("stringer_stations", 0),
      label: "1",
      side: "full",
      spacing_to_next_m: 0.25,
      start_frame_id: m.frame_stations[0].id,
      end_frame_id: m.frame_stations[frameCount - 1].id,
    },
  ];

  const midIdx = Math.max(1, Math.floor(frameCount / 2));
  const seg1 = makeRow("segments", 0);
  seg1.name = domainId === "equipment_bay" ? "前设备区段" : "中段主舱";
  seg1.role = domainId === "equipment_bay" ? "equipment_bay" : "cabin_mid";
  seg1.underfloor_feature = "wingbox_carrythrough";
  seg1.zone_id = m.zones[0].id;
  seg1.bounds = {
    start_frame_id: m.frame_stations[0].id,
    end_frame_id: m.frame_stations[midIdx].id,
    coverage: "full",
  };
  seg1.skin_area = {basis: "geometry"};
  seg1.stringers = [
    {
      ...makeRow("stringers", 0),
      name: "典型长桁 A",
      count: 8,
      height_m: 0.018,
      thickness_m: 0.002,
      root_width_m: 0.01,
      conductivity_w_m_k: 130,
      total_length_m: 10.0, // intentionally deviated from auto for badge test
      crossings: 12,        // intentionally deviated from auto for badge test
    },
  ];
  seg1.windows = [
    {
      ...makeRow("windows", 0),
      name: "侧窗组",
      count: 6,
      area_m2: 0.14,
      u_w_m2_k: 2.1,
      transmittance: 0.62,
      normal: [0, 3, 4], // intentionally unnormalized for normal test
      symmetric: true,
      optical_layers: [{transmittance: 0.8}, {transmittance: 0.78}],
      secondary_inward_fraction: 0.25,
    },
  ];

  const seg2 = makeRow("segments", 1);
  seg2.name = domainId === "equipment_bay" ? "后设备区段" : "后段区域";
  seg2.role = domainId === "equipment_bay" ? "equipment_bay" : "cargo_aft";
  seg2.underfloor_feature = "cargo_bay";
  seg2.zone_id = m.zones[1].id;
  seg2.bounds = {
    start_frame_id: m.frame_stations[midIdx].id,
    end_frame_id: m.frame_stations[frameCount - 1].id,
    coverage: "full",
  };
  seg2.skin_area = {basis: "geometry"};
  seg2.stringers = [
    {
      ...makeRow("stringers", 0),
      name: "后段长桁",
      count: 6,
      height_m: 0.016,
      thickness_m: 0.002,
      root_width_m: 0.01,
      conductivity_w_m_k: 130,
      total_length_m: 5.0,
      crossings: 5,
    },
  ];

  Object.assign(m.thermal_defaults, {
    skin_thickness_m: 0.0015,
    skin_conductivity_w_m_k: 130,
    insulation_thickness_m: 0.05,
    insulation_conductivity_w_m_k: 0.038,
    liner_thickness_m: 0.003,
    liner_conductivity_w_m_k: 0.24,
    emissivity_hot: 0.93,
    emissivity_cold: 0.9,
    cabin_convection_mode: "direct",
    cabin_h_w_m2_k: 12.0,
  });

  for (const s of [seg1, seg2]) {
    s.wall = {
      rib: {clearance_m: 0.08, inner_gap: {enabled: true, thickness_mode: "residual"}},
      net_skin: {
        clearance_m: 0.08,
        outer_gap: {enabled: true, thickness_mode: "fixed", thickness_m: 0.01},
        inner_gap: {enabled: true, thickness_mode: "residual"},
      },
      bands: [{id: `band-${s.id}`, name: "上壁带", fraction: 0.5, clearance_m: 0.08}],
    };
  }

  m.floor_enabled = true;
  seg1.floor = {
    enabled: true,
    area_m2: 18.5,
    position: {mode: "height", height_m: -0.4},
    adjacent: {kind: "external", label: "中央翼盒", temp_mode: "wingbox"},
    method: floorMethod,
    ceiling: {enabled: true, thickness_m: 0.003, conductivity_w_m_k: 0.24},
    insulation: {enabled: true, thickness_m: 0.05, conductivity_w_m_k: 0.038},
    deck: {enabled: true, thickness_m: 0.012, conductivity_w_m_k: 0.35},
    felt: {enabled: false, thickness_m: 0.006, conductivity_w_m_k: 0.043},
    beam: {
      count: 6,
      perimeter_m: 0.24,
      fin_length_m: 0.14,
      conductivity_w_m_k: 130,
      top_area_m2: 0.04,
      bottom_area_m2: 0.04,
      side_area_m2: 0.08,
      conduction_area_m2: 0.004,
    },
    wingbox: {
      length_m: 4.5,
      beam_height_m: 0.16,
      beam_thickness_m: 0.006,
      beam_spacing_m: 0.45,
      beam_count: 6,
      cavity_count: 5,
      outside_h_w_m2_k: 12,
      effective_emissivity: 0.85,
    },
    specified_u_w_m2_k: 1.2,
  };

  m.segments = [seg1, seg2];
  m.partitions = [
    {
      ...makeRow("partitions", 0),
      name: "前压力隔板",
      frame_id: m.frame_stations[0].id,
      left_zone_id: "",
      right_zone_id: m.zones[0].id,
      area_m2: 4.2,
      thickness_m: 0.004,
      conductivity_w_m_k: 130,
      insulation_m: 0.03,
      insulation_k: 0.038,
    },
  ];
  m.internal_loads = [
    {zone_id: m.zones[0].id, people_count: 4, per_person_w: 115, equipment_w: 600},
  ];

  return project;
}

test("insertFramesShift & previewInsertFramesShift preserve UUIDs, shift 16..26->18..28, 5a->7a, zero 15a/15b", () => {
  const baseRows = stations([], 26, 0.5).map((f, i) => ({
    ...f,
    label: String(i + 1),
    material_id: "mat-al",
    height_m: 0.02 + i * 0.001,
    thickness_m: 0.002,
    perimeter_m: 6.0 + i * 0.1,
    root_width_m: 0.01,
    perimeter_factor: 1,
    station_role: "normal",
  }));
  // Inject a legacy suffix frame at index 18 (label "19a") to verify suffix preservation ("19a" -> "21a")
  baseRows[18].label = "19a";
  const frozenBefore = structuredClone(baseRows);
  const oldIds = baseRows.map((r) => r.id);
  const frame16Id = baseRows[15].id;
  const frame19aId = baseRows[18].id;
  const frame26Id = baseRows[25].id;

  // 1. split_interval: after frame "15" (index 14), insert 2 frames
  const preview = previewInsertFramesShift(baseRows, 14, {
    count: 2,
    spacingMode: "split_interval",
    inheritGeometry: true,
  });
  assert.deepEqual(baseRows, frozenBefore, "preview must never mutate source rows");
  assert.equal(preview.deltaLengthM, 0);
  assert.equal(preview.insertedIds.length, 2);
  assert.equal(preview.nextRows.length, 28);

  const res = insertFramesShift(baseRows, 14, {
    count: 2,
    spacingMode: "split_interval",
    inheritGeometry: true,
  });
  assert.deepEqual(baseRows, frozenBefore, "insertFramesShift must never mutate source rows");
  assert.equal(res.deltaLengthM, 0);
  assert.equal(res.nextRows.length, 28);

  // Every existing UUID is 100% preserved and new UUIDs are unique
  const nextIdSet = new Set(res.nextRows.map((r) => r.id));
  assert.equal(nextIdSet.size, 28);
  for (const id of oldIds) {
    assert.ok(nextIdSet.has(id), `existing UUID ${id} must be preserved`);
  }
  for (const id of res.insertedIds) {
    assert.ok(!oldIds.includes(id), `inserted UUID ${id} must be new`);
  }

  // Labels: 15 -> new 16, 17 -> old 16 becomes 18, old 19a becomes 21a, old 26 becomes 28
  assert.equal(res.nextRows[14].label, "15");
  assert.equal(res.nextRows[15].label, "16");
  assert.equal(res.nextRows[16].label, "17");
  assert.equal(res.nextRows.find((r) => r.id === frame16Id).label, "18");
  assert.equal(res.nextRows.find((r) => r.id === frame19aId).label, "21a");
  assert.equal(res.nextRows.find((r) => r.id === frame26Id).label, "28");
  // Zero 15a/15b suffixes produced
  assert.ok(!res.nextRows.some((r) => /^15[a-z]+$/i.test(r.label)));

  // Renumbered diff list accurately tracks oldLabel -> newLabel
  const diff16 = res.renumbered.find((d) => d.id === frame16Id);
  assert.deepEqual(diff16, {id: frame16Id, oldLabel: "16", newLabel: "18"});
  const diff19a = res.renumbered.find((d) => d.id === frame19aId);
  assert.deepEqual(diff19a, {id: frame19aId, oldLabel: "19a", newLabel: "21a"});

  // Split interval preserves total length (3 bays of 0.5/3)
  const oldTotal = baseRows.slice(0, -1).reduce((acc, f) => acc + f.spacing_to_next_m, 0);
  const newTotal = res.nextRows.slice(0, -1).reduce((acc, f) => acc + f.spacing_to_next_m, 0);
  assert.ok(Math.abs(oldTotal - newTotal) < 1e-9);

  // Geometry linearly interpolated when inheritGeometry=true
  assert.equal(res.nextRows[15].material_id, "mat-al");
  assert.ok(res.nextRows[15].perimeter_m > baseRows[14].perimeter_m);
  assert.ok(res.nextRows[15].perimeter_m < baseRows[15].perimeter_m);

  // 2. insert_spacing mode: extends fuselage by count * customSpacingM
  const ext = insertFramesShift(baseRows, 14, {
    count: 3,
    spacingMode: "insert_spacing",
    customSpacingM: 0.6,
    inheritGeometry: false,
  });
  assert.equal(ext.nextRows.length, 29);
  assert.ok(Math.abs(ext.deltaLengthM - 1.8) < 1e-9);
  const extTotal = ext.nextRows.slice(0, -1).reduce((acc, f) => acc + f.spacing_to_next_m, 0);
  assert.ok(Math.abs(extTotal - (oldTotal + 1.8)) < 1e-9);
  assert.equal(ext.nextRows[15].height_m, undefined, "inheritGeometry=false leaves dimensions unset");

  // 3. insert_spacing after the last frame extends cleanly
  const tailExt = insertFramesShift(baseRows, baseRows.length - 1, {
    count: 2,
    spacingMode: "insert_spacing",
    customSpacingM: 0.4,
  });
  assert.equal(tailExt.nextRows.length, 28);
  assert.ok(Math.abs(tailExt.deltaLengthM - 0.8) < 1e-9);
  assert.equal(tailExt.nextRows[25].spacing_to_next_m, 0.4);
  assert.equal(tailExt.nextRows[26].spacing_to_next_m, 0.4);
  assert.equal(tailExt.nextRows[27].spacing_to_next_m, null);
  assert.equal(tailExt.nextRows[26].label, "27");
  assert.equal(tailExt.nextRows[27].label, "28");
});

test("deleteFrameShift & previewDeleteFrameShift mirror backend frame_ops with insert->delete round-trip", () => {
  const project = buildFixture({frameCount: 12});
  const m = project.model;
  // Set deterministic alphanumeric label on frame index 8 ("9" -> "9a") and known stringer crossings.
  m.frame_stations[8].label = "9a";
  m.segments[0].stringers[0].count = 8;
  m.segments[0].stringers[0].crossings = 56;
  const origFrames = structuredClone(m.frame_stations);
  const origTotalLen = origFrames.slice(0, -1).reduce((acc, f) => acc + f.spacing_to_next_m, 0);

  // 1. Insert 2 frames inside seg1 after index 2 (label "3"), then delete both inserted frames -> full round-trip!
  const ins = insertFramesShift(m.frame_stations, 2, {count: 2, spacingMode: "split_interval", inheritGeometry: true});
  const afterInsertModel = structuredClone(m);
  afterInsertModel.frame_stations = ins.nextRows;
  afterInsertModel.segments[0].stringers[0].crossings += 8 * 2; // 72
  assert.equal(afterInsertModel.frame_stations.find(f => f.id === origFrames[8].id).label, "11a");

  // Preview must not mutate input model
  const frozenBefore = structuredClone(afterInsertModel);
  const prev = previewDeleteFrameShift(afterInsertModel, ins.insertedIds[0]);
  assert.equal(prev.ok, true);
  assert.deepEqual(afterInsertModel, frozenBefore);

  // Delete the two inserted frames sequentially
  const del1 = deleteFrameShift(afterInsertModel, ins.insertedIds[0]);
  assert.equal(del1.ok, true);
  assert.equal(del1.nextModel.segments[0].stringers[0].crossings, 64);
  assert.equal(del1.nextModel.frame_stations.find(f => f.id === origFrames[8].id).label, "10a");

  const del2 = deleteFrameShift(del1.nextModel, ins.insertedIds[1]);
  assert.equal(del2.ok, true);
  assert.equal(del2.nextModel.frame_stations.length, origFrames.length);
  assert.equal(del2.nextModel.segments[0].stringers[0].crossings, 56);
  assert.deepEqual(
    del2.nextModel.frame_stations.map(f => ({id: f.id, label: f.label})),
    origFrames.map(f => ({id: f.id, label: f.label})),
  );
  const roundTripLen = del2.nextModel.frame_stations.slice(0, -1).reduce((acc, f) => acc + f.spacing_to_next_m, 0);
  assert.ok(Math.abs(roundTripLen - origTotalLen) < 1e-9);

  // 2. Reference blocking: segment bounds, bulkhead, stringer_stations, and vertical_tail_ref.frame_id
  const segStartBlocked = deleteFrameShift(m, m.frame_stations[0].id);
  assert.equal(segStartBlocked.ok, false);
  assert.match(segStartBlocked.error, /无法删除|引用/);

  const vtailAnchorModel = structuredClone(m);
  vtailAnchorModel.airframe_envelope.vertical_tail_ref.frame_id = vtailAnchorModel.frame_stations[3].id;
  const vtBlocked = deleteFrameShift(vtailAnchorModel, vtailAnchorModel.frame_stations[3].id);
  assert.equal(vtBlocked.ok, false);
  assert.match(vtBlocked.error, /vertical_tail_ref\.frame_id/);

  // 3. Minimum 2 frames enforcement
  const twoFrameModel = structuredClone(m);
  twoFrameModel.segments = [];
  twoFrameModel.partitions = [];
  twoFrameModel.stringer_stations = [];
  twoFrameModel.frame_stations = twoFrameModel.frame_stations.slice(0, 2);
  const minBlocked = deleteFrameShift(twoFrameModel, twoFrameModel.frame_stations[0].id);
  assert.equal(minBlocked.ok, false);
  assert.match(minBlocked.error, /两道隔框/);

  // 4. Deleting first frame advances origin_x_m & reference_datum_m; interior merge updates interpolated_spacing_m
  const unrefModel = structuredClone(m);
  unrefModel.segments = [];
  unrefModel.partitions = [];
  unrefModel.stringer_stations = [];
  unrefModel.origin_x_m = 1.0;
  unrefModel.reference_datum_m = 2.0;
  unrefModel.frame_stations[1].spacing_source = "segment_length";
  unrefModel.frame_stations[1].spacing_to_next_m = null;
  unrefModel.frame_stations[1].interpolated_spacing_m = 0.5;
  unrefModel.frame_stations[2].spacing_source = "segment_length";
  unrefModel.frame_stations[2].spacing_to_next_m = null;
  unrefModel.frame_stations[2].interpolated_spacing_m = 0.4;

  const mergedInterp = deleteFrameShift(unrefModel, unrefModel.frame_stations[2].id);
  assert.equal(mergedInterp.ok, true);
  assert.ok(Math.abs(mergedInterp.nextModel.frame_stations[1].spacing_to_next_m - 0.9) < 1e-9);
  assert.ok(Math.abs(mergedInterp.nextModel.frame_stations[1].interpolated_spacing_m - 0.9) < 1e-9);

  const delFirst = deleteFrameShift(unrefModel, unrefModel.frame_stations[0].id);
  assert.equal(delFirst.ok, true);
  assert.ok(Math.abs(delFirst.nextModel.origin_x_m - 1.5) < 1e-9);
  assert.ok(Math.abs(delFirst.nextModel.reference_datum_m - 2.5) < 1e-9);
});

test("recomputeSegmentStringers calculates L_seg * count and count * N_owned for single or all segments", () => {
  const project = buildFixture({frameCount: 10});
  const frozen = structuredClone(project.model);
  // midIdx = 5 -> seg1 spans frames 0..5 (length = 5 * 0.5 = 2.5m, owned = 6 frames)
  // seg2 spans frames 5..9 (length = 4 * 0.5 = 2.0m, frame 5 is endpoint of seg1 so owned = 4 frames)
  const seg1Id = project.model.segments[0].id;

  const single = recomputeSegmentStringers(project.model, seg1Id);
  assert.deepEqual(project.model, frozen, "must not mutate source model");
  assert.equal(single.updatedCount, 1);
  assert.equal(single.nextModel.segments[0].stringers[0].total_length_m, 2.5 * 8);
  assert.equal(single.nextModel.segments[0].stringers[0].crossings, 8 * 6);
  // seg2 untouched in single-segment mode
  assert.equal(single.nextModel.segments[1].stringers[0].total_length_m, 5.0);

  const all = recomputeSegmentStringers(project.model, null);
  assert.equal(all.updatedCount, 2);
  assert.equal(all.nextModel.segments[0].stringers[0].total_length_m, 20);
  assert.equal(all.nextModel.segments[0].stringers[0].crossings, 48);
  assert.equal(all.nextModel.segments[1].stringers[0].total_length_m, 2.0 * 6);
  assert.equal(all.nextModel.segments[1].stringers[0].crossings, 6 * 4);

  // Recomputing already-synchronized model returns updatedCount = 0
  const stable = recomputeSegmentStringers(all.nextModel, null);
  assert.equal(stable.updatedCount, 0);
});

test("computeVirtualWindow stays inactive <= 60 rows and virtualizes 78-frame large airliner", () => {
  assert.equal(DEFAULT_VIRTUAL_THRESHOLD, 60);

  const small = computeVirtualWindow({rowCount: 60, scrollTop: 0, viewportHeight: 420, rowHeight: 34});
  assert.equal(small.virtualized, false);
  assert.equal(small.startIndex, 0);
  assert.equal(small.endIndex, 60);
  assert.equal(small.topSpacerPx, 0);
  assert.equal(small.bottomSpacerPx, 0);

  const largeTop = computeVirtualWindow({rowCount: 78, scrollTop: 0, viewportHeight: 420, rowHeight: 34, overscan: 6});
  assert.equal(largeTop.virtualized, true);
  assert.equal(largeTop.startIndex, 0);
  assert.ok(largeTop.endIndex < 30);
  assert.equal(
    largeTop.topSpacerPx + (largeTop.endIndex - largeTop.startIndex) * 34 + largeTop.bottomSpacerPx,
    largeTop.totalHeightPx,
  );

  const largeMid = computeVirtualWindow({rowCount: 78, scrollTop: 1200, viewportHeight: 420, rowHeight: 34, overscan: 6});
  assert.equal(largeMid.virtualized, true);
  assert.ok(largeMid.startIndex > 20);
  assert.ok(largeMid.endIndex < 78);
  assert.equal(
    largeMid.topSpacerPx + (largeMid.endIndex - largeMid.startIndex) * 34 + largeMid.bottomSpacerPx,
    largeMid.totalHeightPx,
  );
});

test("SSR verifies AircraftDesignDock, all 4 structural panels, virtualization, gap ordering, FloorSectionSVG, and non-cabin purity", async () => {
  const server = await createServer({
    ...viteConfig,
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const designMod = await server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js");
    const {FloorSectionSVG} = await server.ssrLoadModule("/src/domains/thermal_cabin/layers/FloorSectionSVG.jsx");

    const {
      AircraftDesignDock,
      IconCompartmentPlanform,
      IconFrameRib,
      buildZoneGroupOptions,
      computeSegmentPlanformBounds,
      formatZoneGroupLabel,
      resolvePanelForPath,
      normalizeFocusPath,
      normalizeNormalVector,
      applyFloorTemplate,
    } = designMod;

    // 0. Zone group UI localization keeps raw schema keys intact while displaying natural Chinese
    assert.equal(formatZoneGroupLabel("cockpit"), "驾驶舱");
    assert.equal(formatZoneGroupLabel("cabin"), "客舱");
    assert.equal(formatZoneGroupLabel("zone:cockpit"), "驾驶舱");
    assert.equal(formatZoneGroupLabel("zone:forward-cargo"), "前货舱");
    assert.equal(formatZoneGroupLabel("zone:rear-cargo"), "后货舱");
    assert.equal(formatZoneGroupLabel("flightdeck"), "驾驶舱");
    assert.equal(formatZoneGroupLabel("mission"), "任务舱");
    assert.equal(formatZoneGroupLabel("equipment"), "设备舱");
    assert.equal(formatZoneGroupLabel("main", true), "主温区");
    assert.equal(formatZoneGroupLabel("cockpit", true), "前控区");
    const prefixedOpts = buildZoneGroupOptions("zone:cockpit", false);
    assert.deepEqual(prefixedOpts[0], ["zone:cockpit", "驾驶舱"]);
    assert.equal(prefixedOpts.filter(([, label]) => label === "驾驶舱").length, 1);

    // 1. Focus path normalization & routing across all 3 spatial design modes
    assert.equal(normalizeFocusPath("model.segments[1].wall.net_skin.outer_gap"), "model.segments.1.wall.net_skin.outer_gap");
    assert.equal(resolvePanelForPath("model.airframe_envelope.nose_section.length_m"), "assembly");
    assert.equal(resolvePanelForPath("model.segments.0.skin_area.value_m2"), "assembly");
    assert.equal(resolvePanelForPath("model.frame_stations.14.height_m"), "frames");
    assert.equal(resolvePanelForPath("model.segments.0.stringers.0.crossings"), "frames");
    assert.equal(resolvePanelForPath("model.thermal_defaults.insulation_thickness_m"), "materials");
    assert.equal(resolvePanelForPath("model.segments.0.wall.rib.clearance_m"), "materials");
    assert.equal(resolvePanelForPath("model.segments.0.floor.wingbox.beam_count"), "materials");
    assert.equal(resolvePanelForPath("model.segments.0.windows.0.normal"), "materials");
    assert.equal(resolvePanelForPath("model.internal_loads.0.equipment_w"), "assembly");
    assert.equal(resolvePanelForPath("model.deicing_systems.0.heat_area_m2"), "materials");

    // 2. Normal vector normalization helper & floor template switching
    assert.deepEqual(normalizeNormalVector([0, 3, 4]), [0, 0.6, 0.8]);
    assert.equal(normalizeNormalVector([0, 0, 0]), null);
    const tplFloor = applyFloorTemplate({beam: {count: 4}}, "handoff_wingbox");
    assert.equal(tplFloor.method, "handoff_wingbox");
    assert.equal(tplFloor.ceiling.enabled, true);
    assert.equal(tplFloor.insulation.enabled, true);
    assert.equal(tplFloor.deck.enabled, true);
    assert.equal(tplFloor.beam.count, 4, "switching floor template must preserve beam values");

    // 3. Non-vnext-1 legacy / null model renders compatibility shell without crashing
    for (const legacyProject of [null, {}, {schema_version: 2, model: {name: "旧版飞机", model_version: "v2"}}]) {
      const legacyHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(AircraftDesignDock, {project: legacyProject, onChangeProject: () => {}}),
        ),
      );
      assert.ok(legacyHtml.includes('data-compat="legacy"'));
      assert.ok(legacyHtml.includes("切换到分舱编辑"));
      assert.ok(!legacyHtml.includes("vnext-1"));
    }

    // 4. Panel 1: BodySkeletonPanel (airframe_envelope + zones + merged segments & area closure + partitions)
    const project = buildFixture({frameCount: 26});
    project.model.zones[0].group = "cockpit";
    project.model.zones[1].group = "cabin";
    const skeletonHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          initialTab: "skeleton",
          onToggleWide: () => {},
        }),
      ),
    );
    assert.ok(skeletonHtml.includes('data-path="model.zones.0.group"'), "zone 0 group select rendered");
    assert.ok(skeletonHtml.includes('data-value="cockpit"'), "zone 0 preserves raw cockpit schema key");
    assert.ok(skeletonHtml.includes('data-value="cabin"'), "zone 1 preserves raw cabin schema key");
    assert.ok(skeletonHtml.includes(">驾驶舱<"), "zone 0 displays localized Chinese label");
    assert.ok(skeletonHtml.includes(">客舱<"), "zone 1 displays localized Chinese label");
    assert.ok(!skeletonHtml.includes(">cockpit<"), "zone table must not leak raw cockpit text");
    assert.ok(!skeletonHtml.includes(">cabin<"), "zone table must not leak raw cabin text");
    for (const expected of [
      'data-testid="design-icon-rail"',
      'data-testid="design-tab-materials"',
      'data-testid="design-tab-frames"',
      'data-testid="design-tab-skeleton"',
      'data-testid="design-rail-add-seg"',
      'data-testid="design-pane-bar"',
      "整机总览",
      "舱段结构与面积",
      "端隔板与温区隔板",
      'data-testid="design-diagnostics-badge"',
      'data-testid="design-wide-toggle"',
    ]) {
      assert.ok(skeletonHtml.includes(expected), `missing in skeleton panel: ${expected}`);
    }
    assert.ok(!skeletonHtml.includes(">v4<"), "revision version badge must be removed");
    assert.ok(!skeletonHtml.includes("面积闭合"), "obsolete area closure AI badge copy must be removed");
    assert.ok(!skeletonHtml.includes('data-testid="design-icon-legend"'), "obsolete icon legend footer must be removed");
    assert.ok(!skeletonHtml.includes('class="ad-topbar"'), "obsolete horizontal topbar must be removed");
    assert.ok(!skeletonHtml.includes('data-testid="assembly-segment-strip"'), "obsolete horizontal segment strip must be removed");

    // 4b. Default SegmentAssemblyPanel renders 3-column single-screen inspector + updated aerospace terminology + pure-icon rail planform
    const assemblyHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          onToggleWide: () => {},
        }),
      ),
    );
    for (const expected of [
      'data-testid="panel-assembly"',
      'data-testid="assembly-3col-inspector"',
      'data-testid="assembly-area-closure"',
      'data-testid="assembly-u-value"',
      'data-testid="assembly-wall-advanced"',
      'data-testid="assembly-floor-advanced"',
      `data-testid="design-rail-seg-${project.model.segments[0].id}"`,
      `data-testid="design-rail-seg-${project.model.segments[1].id}"`,
      "ad-planform-svg",
      "ad-field-inline",
      "位置与面积",
      "站位范围",
      "本段总面积",
      "设定舱温",
      "壁板与隔热层",
      "更多壁板参数",
      "壁板剖面图",
      "舷窗、地板与内热源",
      "地板下方区域",
      "更多地板参数",
      "中段主舱",
    ]) {
      assert.ok(assemblyHtml.includes(expected), `missing in assembly panel: ${expected}`);
    }
    assert.ok(!assemblyHtml.includes("中段主舱 (1—14 框)"), "segment pane title must not include parenthetical frame span");
    assert.ok(!assemblyHtml.includes("面积闭合"), "green 面积闭合 badge must be removed");
    assert.ok(!assemblyHtml.includes("FR."), "FR. abbreviations must be removed");
    assert.ok(!assemblyHtml.includes("SECTION A-A"), "SECTION A-A must be replaced with 壁板剖面图");
    assert.ok(!assemblyHtml.includes('data-testid="design-icon-legend"'), "icon legend footer must not render");
    assert.ok(!assemblyHtml.includes('data-testid="assembly-segment-strip"'), "horizontal segment strip must not render");
    assert.ok(!assemblyHtml.includes("ad-th-icon"), "DockCaption must not inject redundant decorative micro-icons next to form labels");

    // 4c. IconFrameRib uses structural I-frame paths (zero egg-like double ellipses)
    const ribHtml = renderToStaticMarkup(React.createElement(IconFrameRib, {size: 16}));
    assert.ok(!ribHtml.includes("<ellipse"), "IconFrameRib must not use egg-like ellipses");
    assert.ok(ribHtml.includes("<path"), "IconFrameRib must render crisp structural paths");

    // 4d. Dynamic IconCompartmentPlanform & custom compartment bounds (arbitrary 1..N custom segments, unique clipPath IDs, >= 2.4px band height)
    const customProject = buildFixture({frameCount: 20});
    const customSeg3 = makeRow("segments", 2);
    customSeg3.id = "custom-seg-single-frame";
    customSeg3.name = "自定义薄舱段";
    customSeg3.zone_id = customProject.model.zones[0].id;
    customSeg3.bounds = {
      start_frame_id: customProject.model.frame_stations[5].id,
      end_frame_id: customProject.model.frame_stations[5].id, // identical start/end -> fallback
      coverage: "full",
    };
    const customSeg4 = makeRow("segments", 3);
    customSeg4.id = "custom-seg-unbound";
    customSeg4.name = "自定义未绑框段";
    customSeg4.zone_id = customProject.model.zones[1].id;
    customSeg4.bounds = {coverage: "full"}; // missing frame bounds -> fallback
    customProject.model.segments.push(customSeg3, customSeg4);

    const bounds4 = computeSegmentPlanformBounds(
      customProject.model.segments,
      customProject.model.frame_stations,
      [],
    );
    assert.equal(bounds4.length, 4);
    assert.ok(bounds4[0][0] === 0 && bounds4[0][1] > 0.4);
    assert.deepEqual(bounds4[2], [0.5, 0.75], "identical-bound custom segment falls back to [idx/total, (idx+1)/total]");
    assert.deepEqual(bounds4[3], [0.75, 1], "unbound custom segment falls back to [idx/total, (idx+1)/total]");

    const customHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {project: customProject}),
      ),
    );
    assert.ok(customHtml.includes('data-testid="design-rail-seg-custom-seg-single-frame"'));
    assert.ok(customHtml.includes('data-testid="design-rail-seg-custom-seg-unbound"'));
    const clipIds = [...customHtml.matchAll(/<clipPath id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(clipIds.length, 4, "4 compartments should render 4 planform clipPaths");
    assert.equal(new Set(clipIds).size, 4, "each IconCompartmentPlanform must have a unique clipPath id");

    const thinPlanformHtml = renderToStaticMarkup(
      React.createElement(IconCompartmentPlanform, {u0: 0.5, u1: 0.5, size: 22, active: true}),
    );
    const heightMatch = thinPlanformHtml.match(/<rect[^>]*height="([0-9.]+)"/);
    assert.ok(heightMatch && Number(heightMatch[1]) >= 2.4, `expected min band height >= 2.4, got ${heightMatch?.[1]}`);

    // 5. Panel 2: FramesStringersPanel (default equal-section grouped view + timeline strip + detail virtualization)
    const largeProject = buildFixture({frameCount: 78});
    const framesGroupedHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: largeProject,
          initialTab: "frames",
        }),
      ),
    );
    for (const expected of [
      "隔框参数",
      'data-testid="frame-timeline-strip"',
      'data-testid="frames-view-mode"',
      'data-testid="frame-groups-table"',
      "机身框位尺与轮廓曲线",
      "等截面分组",
      "逐框明细",
      'data-testid="frames-more-cols-toggle"',
      "更多列",
      "批量粘贴",
      "插入",
      "机身长桁站位",
      "长桁参数",
      "按框距重算",
    ]) {
      assert.ok(framesGroupedHtml.includes(expected), `missing in grouped frames panel: ${expected}`);
    }
    assert.ok(
      !framesGroupedHtml.includes('<td class="ad-fg-num-cell">1000</td>'),
      "grouped frame table must render real SI-converted dimensions, never boolean*1000",
    );

    // Focusing a specific frame auto-switches to virtualized detail view
    const framesHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: largeProject,
          focusPath: "model.frame_stations.0.height_m",
        }),
      ),
    );
    assert.ok(framesHtml.includes('data-virtualized="true"'), "78-frame airliner must activate virtualization");
    assert.ok(framesHtml.includes('data-total-rows="78"'));
    const renderedMatch = framesHtml.match(/data-rendered-rows="(\d+)"/);
    assert.ok(renderedMatch && Number(renderedMatch[1]) < 40, `expected virtualized row count < 40, got ${renderedMatch?.[1]}`);
    for (const expected of [
      "隔框参数",
      'data-testid="frames-more-cols-toggle"',
      "更多列",
      "等距填充",
      "区间复制",
      "批量粘贴",
      "插入",
      "机身长桁站位",
      "长桁参数",
      "按框距重算",
    ]) {
      assert.ok(framesHtml.includes(expected), `missing in detail frames panel: ${expected}`);
    }
    assert.ok(!framesHtml.includes(">隔框类型<"), "low-frequency frame columns should be hidden when 更多列 is OFF");
    assert.ok(!framesHtml.includes(">交叉数<"), "stringer override columns should be hidden when 更多列 is OFF");

    // 5b. Focusing a hidden stringer override column auto-reveals 更多列 and deviation dots
    const framesFocusedHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: largeProject,
          focusPath: "model.segments.0.stringers.0.crossings",
        }),
      ),
    );
    for (const expected of [
      "stringer-len-dev-0-0",
      "stringer-cross-dev-0-0",
      "交叉数",
    ]) {
      assert.ok(framesFocusedHtml.includes(expected), `missing in expanded frames panel: ${expected}`);
    }

    // 6. Panel 3: WallPropertiesPanel (wide dual-column vs narrow SegmentedControl + strict outer->inner gap order)
    const wallWideHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          initialTab: "wall",
          wide: true,
        }),
      ),
    );
    assert.ok(wallWideHtml.includes('data-testid="wall-dual-columns"'));
    assert.ok(wallWideHtml.includes('data-testid="stack-section"'));
    assert.ok(wallWideHtml.includes('data-testid="wall-bands-disclosure"'));
    assert.ok(wallWideHtml.includes("默认壁板材料"));
    assert.ok(wallWideHtml.includes("隔框与长桁处"));
    assert.ok(wallWideHtml.includes("纯蒙皮处"));
    assert.ok(wallWideHtml.includes("壁面分带参数"));
    assert.ok(wallWideHtml.includes("壁板剖面图"));
    assert.ok(wallWideHtml.includes("复制壁面至其他舱段"));
    assert.ok(wallWideHtml.includes("恢复默认值"));
    assert.ok(wallWideHtml.includes("有效隔热层"));
    assert.ok(wallWideHtml.includes("压缩量"));
    assert.ok(wallWideHtml.includes("剩余气隙"));
    assert.ok(wallWideHtml.includes("未分配余量"));
    // Verify strict physical order inside net_skin: 外侧空气夹层 MUST precede 内侧空气夹层!
    const netSkinSlice = wallWideHtml.slice(wallWideHtml.indexOf('data-region="net_skin"'));
    const outerIdx = netSkinSlice.indexOf("外侧空气夹层");
    const innerIdx = netSkinSlice.indexOf("内侧空气夹层");
    assert.ok(outerIdx > 0 && innerIdx > outerIdx, "net_skin must render 外侧空气夹层 before 内侧空气夹层");

    const wallNarrowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          initialTab: "wall",
          wide: false,
        }),
      ),
    );
    assert.ok(wallNarrowHtml.includes('data-testid="wall-region-switcher"'));
    assert.ok(!wallNarrowHtml.includes('data-testid="wall-dual-columns"'));

    // 7. Panel 4: FloorGlazingLoadsPanel (templates + FloorSectionSVG + windows + internal_loads + Ch.3 hardware)
    const floorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          initialTab: "floor_glazing",
          focusPath: "model.segments.0.windows.0.normal",
        }),
      ),
    );
    for (const expected of [
      "气密地板换热",
      "地板各层材料",
      'data-testid="floor-template-switcher"',
      "中央翼盒",
      "货舱与分层梁",
      "指定 U 值",
      'data-testid="floor-section"',
      "舷窗、风挡与日照",
      'data-testid="jump-area-closure-btn"',
      "法向量归一化",
      "装机内热源",
      "防冰、泄漏与内表面辐射",
    ]) {
      assert.ok(floorHtml.includes(expected), `missing in floor/glazing panel: ${expected}`);
    }

    // 7b. External focusPath auto-routes tab, segmentId, wallRegion, and expands owning Ch.3 collapsible
    const focusWallHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project,
          focusPath: "model.segments[1].wall.net_skin.outer_gap.cavity_height_m",
        }),
      ),
    );
    assert.ok(focusWallHtml.includes('data-active-tab="materials"'));
    assert.ok(focusWallHtml.includes('data-region="net_skin"'));
    assert.ok(focusWallHtml.includes("后段区域 围护壁面构造"));
    assert.ok(focusWallHtml.includes('data-path="model.segments.1.wall.net_skin.outer_gap.cavity_height_m"'));

    // 8. Standalone FloorSectionSVG supports specified_u, layered_beam, and legacy design objects
    const specUHtml = renderToStaticMarkup(
      React.createElement(TooltipProvider, null, React.createElement(FloorSectionSVG, {
        floor: {method: "specified_u", specified_u_w_m2_k: 1.45},
        active: true,
      })),
    );
    assert.ok(specUHtml.includes("1.45"));
    assert.ok(specUHtml.includes("直接指定传热系数 U"));
    assert.ok(specUHtml.includes("不拆分地板结构，直接用 U 值计算传热"));
    const legacySvgHtml = renderToStaticMarkup(
      React.createElement(TooltipProvider, null, React.createElement(FloorSectionSVG, {
        design: {mode: "double_cavity_fin_v1", insulation: true, insulation_m: 0.05, beam: true, beam_length_m: 0.12, deck: true, ceiling: true, carpet: true, carpet_m: 0.006},
        active: true,
      })),
    );
    assert.ok(legacySvgHtml.includes('data-testid="floor-section"'));
    assert.ok(legacySvgHtml.includes("50 mm"));

    // 9. Non-cabin domain (`equipment_bay`) renders zero cabin terminology leakage
    const equipProject = buildFixture({frameCount: 12, domainId: "equipment_bay"});
    for (const tab of ["assembly", "skeleton", "frames", "wall", "floor_glazing"]) {
      const equipHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(AircraftDesignDock, {project: equipProject, initialTab: tab}),
        ),
      );
      assert.doesNotMatch(
        equipHtml,
        /座舱|客舱|驾驶舱|默认舱温|舱内对流|舱内换热|向舱放热/,
        `equipment_bay leaked cabin term in tab ${tab}`,
      );
    }
    // 10. Astra P2-03: widebody zone group localization, exact untrimmed custom value preservation, prototype safety
    assert.equal(formatZoneGroupLabel("zone:first", false), "头等舱");
    assert.equal(formatZoneGroupLabel("zone:business", false), "商务舱");
    assert.equal(formatZoneGroupLabel("zone:economy-front", false), "经济舱前段");
    assert.equal(formatZoneGroupLabel("zone:economy-aft", false), "经济舱后段");
    assert.equal(formatZoneGroupLabel("constructor", false), "constructor");
    const untrimmedOpts = buildZoneGroupOptions(" custom_zone ", false);
    assert.ok(untrimmedOpts.some(([key]) => key === " custom_zone "));
  } finally {
    await server.close();
  }
});

test("Astra P1-1 & P1-2: SegmentAssemblyPanel wall nested paths and fixed floor adjacent temperature propagate to U-value preview and TS thermal solver", async () => {
  const server = await createServer({
    ...viteConfig,
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const designMod = await server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js");
    const thermalCore = await server.ssrLoadModule("@thermal-core");
    const {AircraftDesignDock, estimateWallUValue, indexVNextParameters} = designMod;
    const {solveCase} = thermalCore;

    const baseProject = buildFixture({frameCount: 16, floorMethod: "layered_beam"});
    baseProject.model.segments[0].windows[0].normal = [0, 0.6, 0.8];
    const hotGroundScenario = {
      id: "sc-hot-ground",
      label: "地面热天",
      mode: "ground",
      weather: "ISA+35",
      altitude_m: 0,
      ambient_c: 50,
      cabin_c: 24,
      cold: false,
    };
    baseProject.scenario_sets = [{
      id: "pack-astra-p1",
      name: "Astra P1 回归工况",
      scenarios: [hotGroundScenario],
    }];

    // P1-1a: SSR verifies canonical nested data-paths & zero legacy flat wall/floor paths
    const wallFocusedHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: baseProject,
          focusPath: "model.segments.0.wall.net_skin.liner.thickness_m",
        }),
      ),
    );
    assert.ok(wallFocusedHtml.includes('data-testid="assembly-wall-advanced"'), "wall advanced disclosure renders");
    assert.ok(wallFocusedHtml.includes('data-open="true"'), "focusing liner.thickness_m opens wall advanced disclosure");
    for (const canonicalPath of [
      "model.segments.0.wall.net_skin.insulation.thickness_m",
      "model.segments.0.wall.net_skin.skin.thickness_m",
      "model.segments.0.wall.net_skin.insulation.conductivity_w_m_k",
      "model.segments.0.wall.net_skin.liner.thickness_m",
    ]) {
      assert.ok(wallFocusedHtml.includes(`data-path="${canonicalPath}"`), `missing canonical nested path: ${canonicalPath}`);
    }
    for (const wrongPath of [
      "wall.net_skin.insulation_thickness_m",
      "wall.net_skin.skin_thickness_m",
      "wall.net_skin.insulation_conductivity_w_m_k",
      "wall.net_skin.trim_thickness_m",
      "floor.adjacent_temp_c",
    ]) {
      assert.ok(!wallFocusedHtml.includes(wrongPath), `forbidden flat path leaked into DOM: ${wrongPath}`);
    }

    // P1-1b: Editing the exact nested wall paths updates estimateWallUValue, summary chips, AND real TS solver output
    const baseU = estimateWallUValue(baseProject.model, baseProject.model.segments[0]);
    const baseRun = solveCase(exportProject(baseProject), hotGroundScenario);
    const baseTotalW = baseRun.total_w;
    assert.ok(Number.isFinite(baseU) && Number.isFinite(baseTotalW));

    let wallEdited = put(baseProject, "model.segments.0.wall.net_skin.insulation.thickness_m", 0.02);
    wallEdited = put(wallEdited, "model.segments.0.wall.net_skin.insulation.conductivity_w_m_k", 0.055);
    wallEdited = put(wallEdited, "model.segments.0.wall.net_skin.skin.thickness_m", 0.004);
    wallEdited = put(wallEdited, "model.segments.0.wall.net_skin.liner.thickness_m", 0.012);

    const editedU = estimateWallUValue(wallEdited.model, wallEdited.model.segments[0]);
    assert.ok(editedU > baseU * 1.4, `nested wall edits must increase U-value preview (${baseU.toFixed(3)} -> ${editedU.toFixed(3)})`);

    const editedWallHtml = renderToStaticMarkup(
      React.createElement(TooltipProvider, null, React.createElement(AircraftDesignDock, {project: wallEdited})),
    );
    assert.ok(editedWallHtml.includes("蒙皮 4mm"), "summary chip reflects nested skin.thickness_m edit");
    assert.ok(editedWallHtml.includes("导热 0.055"), "summary chip reflects nested insulation.conductivity_w_m_k edit");
    assert.ok(editedWallHtml.includes("恢复默认"), "reset button appears when nested insulation.thickness_m is overridden");

    const wallEditedRun = solveCase(exportProject(wallEdited), hotGroundScenario);
    const wallDeltaW = wallEditedRun.total_w - baseTotalW;
    assert.ok(Math.abs(wallDeltaW) > 100, `nested wall edits must propagate to thermal solver (delta=${wallDeltaW.toFixed(2)} W)`);

    // P1-2a: Floor fixed_temp_c hidden when temp_mode !== "fixed" (wingbox), shown & indexed when temp_mode === "fixed"
    const floorWingboxHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: baseProject,
          focusPath: "model.segments.0.floor.area_m2",
        }),
      ),
    );
    assert.ok(floorWingboxHtml.includes('data-path="model.segments.0.floor.adjacent.temp_mode"'));
    assert.ok(!floorWingboxHtml.includes('data-path="model.segments.0.floor.adjacent.fixed_temp_c"'), "fixed_temp_c must stay hidden in non-fixed mode");

    let floorCold = put(baseProject, "model.segments.0.floor.adjacent.temp_mode", "fixed");
    floorCold = put(floorCold, "model.segments.0.floor.adjacent.fixed_temp_c", -15);
    const floorHot = put(floorCold, "model.segments.0.floor.adjacent.fixed_temp_c", 45);

    const floorFixedHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {
          project: floorCold,
          focusPath: "model.segments.0.floor.adjacent.fixed_temp_c",
        }),
      ),
    );
    assert.ok(floorFixedHtml.includes('data-path="model.segments.0.floor.adjacent.fixed_temp_c"'), "fixed_temp_c renders when temp_mode === fixed");
    assert.ok(floorFixedHtml.includes("-15 °C"), "floor disclosure summary displays fixed adjacent temperature");

    const indexed = indexVNextParameters(floorHot.model, floorCold.model);
    assert.ok(
      indexed.changedEntries.some((entry) => entry.path === "model.segments.0.floor.adjacent.fixed_temp_c"),
      "designIndex tracks model.segments.0.floor.adjacent.fixed_temp_c diffs",
    );

    // P1-2b: Changing floor.adjacent.fixed_temp_c (-15 C -> +45 C) strictly shifts solver adjacent_c & heat load
    const runCold = solveCase(exportProject(floorCold), hotGroundScenario);
    const runHot = solveCase(exportProject(floorHot), hotGroundScenario);
    const coldFloorEntry = runCold.trace.find((row) => row.kind === "floor");
    const hotFloorEntry = runHot.trace.find((row) => row.kind === "floor");
    assert.equal(coldFloorEntry?.inputs?.adjacent_c, -15, "solver reads floor.adjacent.fixed_temp_c = -15 C");
    assert.equal(hotFloorEntry?.inputs?.adjacent_c, 45, "solver reads floor.adjacent.fixed_temp_c = +45 C");
    const floorLoadDelta = runHot.total_w - runCold.total_w;
    assert.ok(floorLoadDelta > 50, `fixed_temp_c change (-15 -> +45 C) must increase heat load in solver (delta=${floorLoadDelta.toFixed(2)} W)`);
  } finally {
    await server.close();
  }
});

test("diagnostics formatter, fuselage partition slider, and resizable columns render & behave cleanly", async () => {
  const server = await createServer({
    ...viteConfig,
    server: {middlewareMode: true, hmr: false},
    appType: "custom",
    logLevel: "silent",
  });
  try {
    const [
      {TooltipProvider},
      {formatDiagnosticEntry, formatDiagnosticSummary},
      {
        AircraftDesignDock,
        buildPartitionSliderModel,
        applyPartitionStopMove,
        scaleFramesToTargetLength,
      },
      {loadColumnWidths},
    ] = await Promise.all([
      server.ssrLoadModule("/src/components/ui/tooltip.tsx"),
      server.ssrLoadModule("/src/workflow/values.js"),
      server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js"),
      server.ssrLoadModule("/src/workbench/ui/useResizableColumns.jsx"),
    ]);

    // 1. Diagnostic formatter must never stringify objects into "[object Object]"
    const rawDiags = [
      {severity: "warning", path: "model.zones.0.volume_m3", message: "容积选填"},
      {severity: "error", path: "model.segments.0.bounds.end_frame_id", message: "止框无效"},
      {severity: "error", path: "model.segments.1.skin_area.value_m2", message: "净面积为负"},
      {severity: "error", path: "model.segments.1.skin_area.value_m2", message: "净面积为负"},
      {severity: "error", path: "model.frame_stations.2.spacing_to_next_m", message: "框间距待补"},
      {severity: "error", path: "model.segments.2.bounds.start_frame_id", message: "起框待补"},
    ];
    assert.equal(formatDiagnosticEntry(rawDiags[1]), "舱段 1：止框无效");
    const summary = formatDiagnosticSummary(rawDiags, {maxItems: 2});
    assert.ok(!summary.includes("[object Object]"), `must never contain [object Object]: ${summary}`);
    assert.ok(summary.includes("舱段 1：止框无效"), "must format structured error with readable location");
    assert.ok(summary.includes("共 4 项"), `must prioritize errors, deduplicate, and show total count: ${summary}`);

    // 2. Partition slider chain construction, atomic neighbor stop drag, and clamping
    const project = buildFixture({frameCount: 16});
    const model = project.model;
    const f0 = model.frame_stations[0].id;
    const f8 = model.frame_stations[8].id;
    const f15 = model.frame_stations[15].id;
    model.segments = [
      {...model.segments[0], id: "seg-fwd", name: "前舱", bounds: {start_frame_id: f0, end_frame_id: f8, coverage: "full"}},
      {...structuredClone(model.segments[0]), id: "seg-aft", name: "后舱", bounds: {start_frame_id: f8, end_frame_id: f15, coverage: "full"}},
    ];
    const sliderModel = buildPartitionSliderModel(model.segments, model.frame_stations);
    assert.equal(sliderModel.frames.length, model.frame_stations.length);
    const sharedStop = sliderModel.stops.find((s) => s.kind === "shared");
    assert.ok(sharedStop, "contiguous segments must expose a draggable shared bulkhead stop");
    // Give both segments explicit stringer crossings matching initial span, then shrink seg-fwd via drag
    model.segments[0].stringers = [
      {id: "str-fwd", name: "典型长桁", count: 54, height_m: 0.019, thickness_m: 0.0012, root_width_m: 0.014, conductivity_w_m_k: 120.8, total_length_m: 216, crossings: 54 * 9},
    ];
    model.segments[1].stringers = [
      {id: "str-aft", name: "典型长桁", count: 54, height_m: 0.019, thickness_m: 0.0012, root_width_m: 0.014, conductivity_w_m_k: 120.8, total_length_m: 189, crossings: 54 * 7},
    ];
    const moved = applyPartitionStopMove(model.segments, sharedStop, sharedStop.frameIdx - 2, sliderModel.frames, model.frame_stations);
    assert.ok(moved, "valid stop move returns updated segments");
    const expectedFrameId = sliderModel.frames[sharedStop.frameIdx - 2].id;
    assert.equal(moved[sharedStop.leftSegIndex].bounds.end_frame_id, expectedFrameId);
    assert.equal(moved[sharedStop.rightSegIndex].bounds.start_frame_id, expectedFrameId);
    assert.equal(moved[0].stringers[0].crossings, 54 * 7, "shrinking segment via stop drag auto-syncs crossings so it never exceeds count * owned");
    assert.equal(moved[1].stringers[0].crossings, 54 * 9, "expanding adjacent segment via stop drag auto-syncs crossings");

    // Clamping prevents crossing neighbor bounds (start < end invariant preserved)
    const clampedOut = applyPartitionStopMove(model.segments, sharedStop, 9999, sliderModel.frames);
    const maxAllowedId = sliderModel.frames[sharedStop.maxIdx].id;
    if (clampedOut) {
      assert.equal(clampedOut[sharedStop.leftSegIndex].bounds.end_frame_id, maxAllowedId);
      assert.equal(clampedOut[sharedStop.rightSegIndex].bounds.start_frame_id, maxAllowedId);
    }

    // 3. Proportional fuselage length scaling preserves frame IDs and scales total length accurately
    const scaledFrames = scaleFramesToTargetLength(model.frame_stations, 20);
    assert.ok(scaledFrames && scaledFrames.length === model.frame_stations.length);
    const scaledSum = scaledFrames.slice(0, -1).reduce((acc, f) => acc + (f.spacing_to_next_m ?? 0), 0);
    assert.ok(Math.abs(scaledSum - 20) < 1e-6, `scaled fuselage length should equal 20 m, got ${scaledSum}`);
    assert.deepEqual(
      scaledFrames.map((f) => f.id),
      model.frame_stations.map((f) => f.id),
      "scaling must preserve all frame UUIDs",
    );

    // 4. Column width loader returns defaults cleanly in SSR
    const colWidths = loadColumnWidths("wb:test:cols", [
      {key: "a", defaultWidth: 120},
      {key: "b", defaultWidth: 80},
    ]);
    assert.deepEqual(colWidths, {a: 120, b: 80});

    // 5. SSR verify left rail hierarchy ("整机"/"分舱"), partition slider, and resizable column handles
    const skeletonHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {project, initialTab: "skeleton"}),
      ),
    );
    assert.ok(skeletonHtml.includes(">整机<"), "left icon rail displays 整机 group tag");
    assert.ok(skeletonHtml.includes('data-testid="fuselage-partition-slider"'), "global skeleton panel renders gradient-stop partition slider");
    assert.ok(skeletonHtml.includes('data-col-resize="name"'), "segments table renders drag-to-resize column handles");

    const framesHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {project, initialTab: "frames"}),
      ),
    );
    assert.ok(framesHtml.includes('data-col-resize="spacing"'), "frames table renders drag-to-resize column handles");

    // 6. Floor toggle gates underfloor_feature dropdown in SegmentAssemblyPanel
    const floorOffProj = structuredClone(project);
    floorOffProj.model.segments[0].floor.enabled = false;
    floorOffProj.model.segments[0].underfloor_feature = "wingbox_carrythrough";
    const floorOffHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AircraftDesignDock, {project: floorOffProj, initialTab: "assembly"}),
      ),
    );
    assert.ok(
      floorOffHtml.includes('data-testid="assembly-floor-disabled"'),
      "disabled floor must show muted disabled notice instead of active underfloor dropdown",
    );
    assert.ok(
      !floorOffHtml.includes("model.segments.0.underfloor_feature"),
      "underfloor_feature dropdown must not render while floor.enabled is false",
    );

    // 7. Blank vnext-1 aircraft renders dashed aircraft blueprint silhouette (never null / generic box)
    const {renderThermalCatalogSilhouette} = await server.ssrLoadModule(
      "/src/domains/thermal_cabin/production/ThermalCatalogSilhouette.jsx",
    );
    const {blankProject} = await server.ssrLoadModule("/src/domains/thermal_cabin/editor/editorModel.js");
    const blankSilhouetteEl = renderThermalCatalogSilhouette({default_project: blankProject()});
    assert.ok(blankSilhouetteEl, "blank vnext-1 aircraft must return an aircraft silhouette, not null");
    const blankSilhouetteHtml = renderToStaticMarkup(blankSilhouetteEl);
    assert.ok(blankSilhouetteHtml.includes('data-blank-draft="true"'), "blank draft silhouette renders dashed aircraft outline");
    assert.ok(!blankSilhouetteHtml.includes("tno-chassis"), "blank aircraft must never fall back to generic box chassis");
  } finally {
    await server.close();
  }
});

test("in-memory Vite build bundles design/index.js cleanly with zero resolution errors", async () => {
  await build({
    ...viteConfig,
    build: {
      write: false,
      rolldownOptions: {input: resolve(designDir, "index.js")},
    },
  });
});

test("static design-system & security scan: zero raw HTML controls, zero hex, zero wb/ds CSS vars, zero unsafe sinks", () => {
  const designFiles = readdirSync(designDir)
    .filter((name) => !name.endsWith(".test.mjs"))
    .map((name) => ({name, fullPath: join(designDir, name)}));
  designFiles.push({name: "layers/FloorSectionSVG.jsx", fullPath: floorSvgPath});

  const hexPattern = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  const rawControlPattern = /<(?:button|input|select|textarea|table|label|details)(?=[\s>/])/g;
  const storagePattern = /\b(?:localStorage|sessionStorage)\b/g;
  const htmlSinkPattern = /\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML)\b/g;

  for (const {name, fullPath} of designFiles) {
    const raw = readFileSync(fullPath, "utf8");
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

    assert.equal(raw.includes("\u00b7"), false, `forbidden U+00B7 middle dot found in ${name}`);
    assert.equal(stripped.match(htmlSinkPattern), null, `forbidden HTML sink in ${name}`);
    assert.equal(stripped.match(storagePattern), null, `forbidden browser storage usage in ${name}`);
    assert.equal(stripped.match(hexPattern), null, `hardcoded hex color found in ${name}`);

    if (name.endsWith(".jsx")) {
      assert.equal(stripped.match(rawControlPattern), null, `raw HTML control found in ${name}`);
    }
    if (name.endsWith(".css")) {
      assert.equal(
        stripped.match(/--(?:wb|ds)-[a-z0-9-]+\s*:/g),
        null,
        `CSS must not declare --wb-* or --ds-* custom properties in ${name}`,
      );
    }
  }
});
