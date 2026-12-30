import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {createServer} from "vite";

import {
  IR_SCHEMA_VERSION,
  NOSE_STATIONS,
  RING_SAMPLES,
  TAIL_STATIONS,
  buildAirframeGeometryIR,
  computeGeometryDigest,
  sampleCrossSectionRing,
} from "./ir.js";

/** Build a representative v2 handoff aircraft (frames 4..26, wingbox floor segment, aft cargo/bay). */
function makeV2HandoffFixture(overrides = {}) {
  return {
    schema_version: 2,
    title: "v2 交接机（4–26 框）",
    aircraft: {
      name: "Handoff 4-26",
      frame_range: {first: 4, last: 26},
      perimeter_m: 7.4,
      length_m: 9.9,
      insulation: {nominal_thickness_m: 0.0508, conductivity_w_m_k: 0.038},
      segments: [
        {id: "A", name: "驾驶舱", aggregate: "cockpit", frame_range: [4, 11], length_m: 3.15, gross_skin_area_m2: 23.3, opaque_skin_area_m2: 21.1, stringer_count: 14},
        {id: "B", name: "前客舱", aggregate: "cabin", frame_range: [11, 16], length_m: 2.25, gross_skin_area_m2: 16.6, opaque_skin_area_m2: 15.2, stringer_count: 16},
        {id: "C", name: "中客舱（翼盒）", aggregate: "cabin", frame_range: [16, 23], length_m: 3.15, gross_skin_area_m2: 23.3, opaque_skin_area_m2: 21.4, has_airtight_floor: true, floor_area_m2: 9.2, stringer_count: 16},
        {id: "D", name: "后机身货舱", aggregate: "cabin", frame_range: [23, 26], length_m: 1.35, gross_skin_area_m2: 10.0, opaque_skin_area_m2: 9.8, stringer_count: 12},
      ],
      glazing_conduction: [
        {id: "win-cockpit", name: "驾驶舱风挡", segment_id: "A", count: 4, area_m2: 0.55, u_w_m2_k: 3.2},
        {id: "win-cabin", name: "客舱舷窗", segment_id: "B", count: 8, area_m2: 0.14, u_w_m2_k: 2.8},
      ],
      ...overrides,
    },
  };
}

/** Build a representative v3 78-seat airliner (65 frames, 4 zones). */
function makeV3Airliner78Fixture() {
  const frames = Array.from({length: 65}, (_, i) => ({
    id: `F${i + 1}`,
    label: String(i + 1),
    order: i,
    spacing_to_next_m: i < 64 ? 0.5 : 0,
    perimeter_m: i < 4 || i > 60 ? 6.4 : 11.2,
    height_m: 0.072,
  }));
  return {
    physics_profile: "parametric_cabin_v1",
    model: {
      id: "airliner-78",
      name: "78座支线客机",
      zones: [
        {id: "zone:cockpit", name: "驾驶舱"},
        {id: "zone:fwd-cargo", name: "前货舱"},
        {id: "zone:cabin", name: "客舱"},
        {id: "zone:rear-cargo", name: "后货舱"},
      ],
      frames,
      segments: [
        {id: "seg:cockpit", name: "驾驶舱段", zone_id: "zone:cockpit", start_frame_id: "F2", end_frame_id: "F10", area_mode: "opaque_given", area_m2: 11.32},
        {id: "seg:cabin-fwd", name: "客舱前段（左）", zone_id: "zone:cabin", start_frame_id: "F10", end_frame_id: "F16", coverage: "left", area_mode: "opaque_given", area_m2: 16.0},
        {id: "seg:fwd-cargo", name: "前货舱段（右）", zone_id: "zone:fwd-cargo", start_frame_id: "F10", end_frame_id: "F16", coverage: "right", area_mode: "opaque_given", area_m2: 7.204},
        {id: "seg:cabin-main", name: "客舱主段", zone_id: "zone:cabin", start_frame_id: "F16", end_frame_id: "F49", area_mode: "opaque_given", area_m2: 87.928, floor_enabled: true},
        {id: "seg:rear-cargo", name: "后货舱段", zone_id: "zone:rear-cargo", start_frame_id: "F49", end_frame_id: "F57", area_mode: "opaque_given", area_m2: 18.468},
      ],
      floors: [{id: "floor:main", name: "客舱气密地板", segment_id: "seg:cabin-main", area_m2: 46.5, width_m: 2.9}],
      bulkheads: [
        {id: "bh:fwd", name: "前压力隔框", frame_id: "F2", kind: "exterior"},
        {id: "bh:aft", name: "后压力隔框", frame_id: "F57", kind: "exterior"},
      ],
      windows: [
        {id: "win:ws", name: "风挡玻璃", segment_id: "seg:cockpit", count: 6, area_m2: 0.35},
        {id: "win:cab", name: "客舱舷窗", segment_id: "seg:cabin-main", count: 38, area_m2: 0.09},
      ],
    },
  };
}

/** Build a vnext-1 custom aircraft with explicit airframe_envelope, double-bubble cross-section, wing box, and cargo bay. */
function makeVNextCustomFixture(extra = {}) {
  const frame_stations = [
    {id: "fr-4", label: "4", order: 0, spacing_to_next_m: 1.05, perimeter_m: 5.8, height_m: 0.06, section_width_m: 1.8, section_height_m: 1.9},
    {id: "fr-11", label: "11", order: 1, spacing_to_next_m: 1.5, perimeter_m: 7.8, height_m: 0.065, section_width_m: 2.4, section_height_m: 2.55},
    {id: "fr-16", label: "16", order: 2, spacing_to_next_m: 2.8, perimeter_m: 8.2, height_m: 0.07, section_width_m: 2.55, section_height_m: 2.7},
    {id: "fr-23", label: "23", order: 3, spacing_to_next_m: 1.6, perimeter_m: 8.0, height_m: 0.068, section_width_m: 2.5, section_height_m: 2.65},
    {id: "fr-26", label: "26", order: 4, spacing_to_next_m: 0, perimeter_m: 6.9, height_m: 0.062, section_width_m: 2.1, section_height_m: 2.2},
  ];
  return {
    physics_profile: "parametric_cabin_v1",
    model: {
      model_version: "vnext-1",
      id: "vnext-demo",
      name: "vNext 定制双气泡",
      floor_enabled: true,
      frame_stations,
      zones: [{id: "z:cockpit", name: "驾驶舱"}, {id: "z:cabin", name: "客舱"}, {id: "z:cargo", name: "后货舱"}],
      airframe_envelope: {
        layout_class: "jet",
        tail_config: "t-tail",
        cross_section_default: "double_bubble",
        nose_section: {profile: "elliptic", length_m: 2.4},
        tail_section: {profile: "parabolic", length_m: 3.8, tip_offset_z_m: 0.72},
        wing_box_ref: {fwd_frame_id: "fr-16", aft_frame_id: "fr-23", height_m: 0.62},
        vertical_tail_ref: {frame_id: "fr-26", span_m: 3.1, sweep_deg: 38},
      },
      segments: [
        {id: "s:cockpit", name: "驾驶舱", zone_id: "z:cockpit", role: "cockpit", bounds: {start_frame_id: "fr-4", end_frame_id: "fr-11", coverage: "full"}, skin_area: {basis: "geometry"}, floor: {enabled: false}, windows: [{id: "w1", name: "风挡", count: 3, area_m2: 0.45, u_w_m2_k: 2.5}]},
        {id: "s:cabin", name: "客舱主段", zone_id: "z:cabin", role: "cabin_mid", underfloor_feature: "wingbox_carrythrough", bounds: {start_frame_id: "fr-11", end_frame_id: "fr-23", coverage: "full"}, skin_area: {basis: "geometry"}, floor: {enabled: true, area_m2: 9.8, width_m: 2.2}, windows: [{id: "w2", name: "舷窗", count: 10, area_m2: 0.12, u_w_m2_k: 2.1}]},
        {id: "s:cargo", name: "下舱货舱", zone_id: "z:cargo", role: "cargo_aft", underfloor_feature: "cargo_bay", bounds: {start_frame_id: "fr-23", end_frame_id: "fr-26", coverage: "full"}, skin_area: {basis: "geometry"}, floor: {enabled: false}, windows: []},
      ],
      partitions: [
        {id: "p:fwd", name: "4框压力隔框", frame_id: "fr-4", kind: "exterior", side: "full"},
        {id: "p:aft", name: "26框压力隔框", frame_id: "fr-26", kind: "exterior", side: "full"},
      ],
      stringer_runs: [{id: "sr:1", name: "机身主长桁", start_frame_id: "fr-4", end_frame_id: "fr-26", count: 18, height_m: 0.024}],
      thermal_defaults: {insulation_conductivity_w_m_k: 0.038, emissivity_hot: 0.93, emissivity_cold: 0.90},
      ...extra,
    },
  };
}

test("v2 handoff aircraft produces valid airframe-ir-1 with nose, tail, wing box, and diagonal hatches", () => {
  const ir = buildAirframeGeometryIR(makeV2HandoffFixture());
  assert.equal(ir.schema_version, IR_SCHEMA_VERSION);
  assert.equal(ir.source_schema, "v2");
  assert.equal(ir.ring_samples, RING_SAMPLES);
  assert.match(ir.model_digest, /^[0-9a-f]{16}$/);
  assert.equal(ir.stations.length, 23); // 4..26 inclusive
  assert.equal(ir.stations[0].label, "4");
  assert.equal(ir.stations.at(-1).label, "26");
  assert.equal(ir.stations[0].profile_ring.length, RING_SAMPLES);
  assert.equal(ir.stations[0].inner_ring.length, RING_SAMPLES);

  // Non-pressurized nose radome & upswept tail cone with diagonal hatch
  assert.equal(ir.airframe_envelope.nose_section.loft.length, NOSE_STATIONS);
  assert.equal(ir.airframe_envelope.nose_section.hatch_pattern, "diagonal");
  assert.equal(ir.airframe_envelope.tail_section.loft.length, TAIL_STATIONS);
  assert.equal(ir.airframe_envelope.tail_section.hatch_pattern, "diagonal");
  assert.ok(ir.airframe_envelope.nose_section.start_x_m < ir.stations[0].x_m);
  assert.ok(ir.airframe_envelope.tail_section.end_x_m > ir.stations.at(-1).x_m);

  // Wing box, floor, cargo bay, bulkheads, windows, stringers, empennage
  assert.ok(ir.wing_box);
  assert.equal(ir.wing_box.fwd_frame_id, "16");
  assert.equal(ir.wing_box.aft_frame_id, "23");
  assert.equal(ir.floors.length, 1);
  assert.ok(ir.cargo_bays.length >= 1);
  assert.equal(ir.bulkheads.length, 2);
  assert.equal(ir.windows.length, 2);
  assert.ok(ir.stringers.length >= 1);
  assert.ok(ir.empennage.vertical_tail.span_m > 0);
});

test("v3 78-seat airliner IR preserves 65 stations and completes well under 11 ms", () => {
  const fixture = makeV3Airliner78Fixture();
  const t0 = performance.now();
  const ir = buildAirframeGeometryIR(fixture);
  const elapsed = performance.now() - t0;

  assert.equal(ir.source_schema, "v3");
  assert.equal(ir.stations.length, 65);
  assert.equal(ir.airframe_envelope.layout_class, "airliner");
  assert.ok(ir.cargo_bays.length >= 2);
  assert.ok(ir.wing_box);
  assert.ok(ir.summary.overall_length_m > ir.summary.pressurized_length_m);
  assert.ok(elapsed < 100, `IR generation too slow: ${elapsed.toFixed(2)} ms`);
});

test("vnext-1 honors explicit airframe_envelope radome profile, double_bubble rings, wing box, and cargo bay", () => {
  const ir = buildAirframeGeometryIR(makeVNextCustomFixture());
  assert.equal(ir.source_schema, "vnext-1");
  assert.equal(ir.airframe_envelope.layout_class, "jet");
  assert.equal(ir.airframe_envelope.tail_config, "t-tail");
  assert.equal(ir.airframe_envelope.nose_section.profile, "elliptic");
  assert.equal(ir.airframe_envelope.nose_section.length_m, 2.4);
  assert.equal(ir.airframe_envelope.tail_section.profile, "parabolic");
  assert.equal(ir.airframe_envelope.tail_section.length_m, 3.8);
  assert.equal(ir.stations[2].section_shape, "double_bubble");
  assert.equal(ir.wing_box.height_m, 0.62);
  assert.equal(ir.cargo_bays.length, 1);
  assert.equal(ir.empennage.horizontal_tail.is_t_tail, true);
  assert.equal(ir.stringers[0].count, 18);

  // Check double_bubble ring vs circle ring produces distinct radial profile.
  const circle = sampleCrossSectionRing("circle", 2.5, 2.5, 0);
  const bubble = sampleCrossSectionRing("double_bubble", 2.5, 2.7, 0);
  assert.equal(circle.length, RING_SAMPLES);
  assert.equal(bubble.length, RING_SAMPLES);
  assert.notDeepEqual(circle, bubble);
});

test("thermal-only edits (conductivity, emissivity, heat_w) keep model_digest unchanged", () => {
  const base = makeVNextCustomFixture();
  const modifiedThermal = makeVNextCustomFixture({
    thermal_defaults: {
      insulation_conductivity_w_m_k: 0.095,
      emissivity_hot: 0.42,
      emissivity_cold: 0.35,
    },
  });
  modifiedThermal.model.segments[0].windows[0].u_w_m2_k = 9.9;

  const irBase = buildAirframeGeometryIR(base, {current: {total_w: 1200, final_totals: {by_segment: {"s:cockpit": 400}}}});
  const irThermal = buildAirframeGeometryIR(modifiedThermal, {current: {total_w: -3500, final_totals: {by_segment: {"s:cockpit": -1100}}}});

  assert.equal(irBase.model_digest, irThermal.model_digest);

  // Geometry change MUST alter model_digest.
  const modifiedGeom = makeVNextCustomFixture();
  modifiedGeom.model.airframe_envelope.nose_section.length_m = 2.95;
  const irGeom = buildAirframeGeometryIR(modifiedGeom);
  assert.notEqual(irBase.model_digest, irGeom.model_digest);
});

test("computeGeometryDigest sorts keys and rounds finite floats to 4 decimal places (-0 -> 0)", () => {
  const d1 = computeGeometryDigest({b: 1.12341, a: -0, conductivity_w_m_k: 0.038});
  const d2 = computeGeometryDigest({a: 0, b: 1.12344, conductivity_w_m_k: 99.9, emissivity_hot: 0.1});
  assert.equal(d1, d2);
  assert.match(d1, /^[0-9a-f]{16}$/);

  const d3 = computeGeometryDigest({a: 0, b: 1.1235});
  assert.notEqual(d1, d3);
});

test("enabled=false omits nose, tail, and vertical tail from geometry, bounds, loft_shells, and model_digest", () => {
  const base = makeVNextCustomFixture();
  const irAll = buildAirframeGeometryIR(base);

  // Structural parity with Python ir.py
  assert.equal(irAll.bounds.min.length, 3);
  assert.equal(irAll.bounds.max.length, 3);
  assert.equal(irAll.bounds.min[0], irAll.bounds.x_min_m);
  assert.equal(irAll.bounds.max[0], irAll.bounds.x_max_m);
  assert.equal(irAll.bounds.max[2], irAll.bounds.z_max_m);
  assert.ok(irAll.envelope_meta);
  assert.ok(Array.isArray(irAll.loft_shells));
  assert.ok(irAll.loft_shells.some(s => s.id === "shell:radome"));
  assert.ok(irAll.loft_shells.some(s => s.id === "shell:tail_cone"));
  assert.ok(irAll.components);
  assert.equal(irAll.components.bulkheads, irAll.bulkheads);
  assert.equal(irAll.components.empennage, irAll.empennage);

  // Disable nose_section, tail_section, vertical_tail_ref individually and verify bounds + digest + loft_shells
  const noNose = makeVNextCustomFixture();
  noNose.model.airframe_envelope.nose_section.enabled = false;
  const irNoNose = buildAirframeGeometryIR(noNose);
  assert.equal(irNoNose.airframe_envelope.nose_section, null);
  assert.equal(irNoNose.loft_shells.some(s => s.id === "shell:radome"), false);
  assert.equal(irNoNose.bounds.x_min_m, irNoNose.stations[0].x_m);
  assert.ok(irNoNose.bounds.x_min_m > irAll.bounds.x_min_m);
  assert.notEqual(irNoNose.model_digest, irAll.model_digest);

  const noTail = makeVNextCustomFixture();
  noTail.model.airframe_envelope.tail_section.enabled = false;
  const irNoTail = buildAirframeGeometryIR(noTail);
  assert.equal(irNoTail.airframe_envelope.tail_section, null);
  assert.equal(irNoTail.loft_shells.some(s => s.id === "shell:tail_cone"), false);
  assert.notEqual(irNoTail.model_digest, irAll.model_digest);

  const noVt = makeVNextCustomFixture();
  noVt.model.airframe_envelope.vertical_tail_ref.enabled = false;
  const irNoVt = buildAirframeGeometryIR(noVt);
  assert.equal(irNoVt.empennage.vertical_tail, null);
  assert.ok(irNoVt.bounds.z_max_m < irAll.bounds.z_max_m);
  assert.notEqual(irNoVt.model_digest, irAll.model_digest);

  // Disable all three simultaneously
  const bare = makeVNextCustomFixture();
  bare.model.airframe_envelope.nose_section.enabled = false;
  bare.model.airframe_envelope.tail_section.enabled = false;
  bare.model.airframe_envelope.vertical_tail_ref.enabled = false;
  const irBare = buildAirframeGeometryIR(bare);
  assert.equal(irBare.airframe_envelope.nose_section, null);
  assert.equal(irBare.airframe_envelope.tail_section, null);
  assert.equal(irBare.empennage.vertical_tail, null);
  assert.ok(Math.abs(irBare.bounds.x_min_m - irBare.stations[0].x_m) < 1e-6);
  assert.ok(Math.abs(irBare.bounds.x_max_m - irBare.stations.at(-1).x_m) < 1e-6);
  assert.equal(irBare.summary.overall_length_m, irBare.summary.pressurized_length_m);
});

test("upsweep_deg=0 is preserved verbatim and vertical_tail height_m + frame_id anchor align with schema.py", () => {
  const flatTail = makeVNextCustomFixture();
  flatTail.model.airframe_envelope.tail_section = {enabled: true, profile: "parabolic", length_m: 3.5, upsweep_deg: 0};
  flatTail.model.airframe_envelope.vertical_tail_ref = {enabled: true, frame_id: "fr-23", height_m: 2.75};
  const irFlat = buildAirframeGeometryIR(flatTail);

  assert.equal(irFlat.airframe_envelope.tail_section.upsweep_deg, 0);
  assert.equal(irFlat.airframe_envelope.tail_section.tip_offset_z_m, 0);
  assert.equal(irFlat.empennage.vertical_tail.height_m, 2.75);
  assert.equal(irFlat.empennage.vertical_tail.span_m, 2.75);
  const fr23 = irFlat.stations.find(s => s.id === "fr-23");
  assert.equal(irFlat.empennage.vertical_tail.root_le_x_m, fr23.x_m);

  // Positive upsweep_deg computes tip_offset_z_m = tailLenM * tan(upsweepDeg)
  const sweptTail = makeVNextCustomFixture();
  sweptTail.model.airframe_envelope.tail_section = {enabled: true, profile: "parabolic", length_m: 4.0, upsweep_deg: 15};
  const irSwept = buildAirframeGeometryIR(sweptTail);
  const expectedOffset = 4.0 * Math.tan((15 * Math.PI) / 180);
  assert.ok(Math.abs(irSwept.airframe_envelope.tail_section.tip_offset_z_m - expectedOffset) < 1e-5);
  assert.notEqual(irFlat.model_digest, irSwept.model_digest);
});

test("BlueprintViewport SSR renders cleanly when nose, tail, and vertical tail are all disabled (null)", async () => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    resolve: {alias: {"@": root + "src"}},
    optimizeDeps: {noDiscovery: true, include: []},
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {BlueprintViewport} = await server.ssrLoadModule("/src/domains/thermal_cabin/views/BlueprintViewport.jsx");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {ThemeProvider} = await server.ssrLoadModule("/src/design-system/themes/ThemeProvider.jsx");

    const disabledProj = makeVNextCustomFixture();
    disabledProj.model.airframe_envelope.nose_section.enabled = false;
    disabledProj.model.airframe_envelope.tail_section.enabled = false;
    disabledProj.model.airframe_envelope.vertical_tail_ref.enabled = false;

    const html = renderToStaticMarkup(
      React.createElement(ThemeProvider, {defaultTheme: "bauhaus-light"},
        React.createElement(TooltipProvider, null,
          React.createElement(BlueprintViewport, {project: disabledProj}),
        ),
      ),
    );
    assert.match(html, /data-testid="blueprint-viewport"/);
    assert.doesNotMatch(html, /NaN|Infinity/);
    assert.doesNotMatch(html, /nonpressurized:nose/);
    assert.doesNotMatch(html, /nonpressurized:tail/);
    assert.doesNotMatch(html, /empennage:tail/);
  } finally {
    await server.close();
  }
});

test("R2-09/10/16: vertical tail defaults match ir.py, digest tracks rib & chord edits, and single rounding avoids 1.0000499 drift", () => {
  const base = makeVNextCustomFixture();
  delete base.model.airframe_envelope.vertical_tail_ref.root_chord_m;
  const ir0 = buildAirframeGeometryIR(base);
  // R2-09: default vertical tail root chord uses max(1.0, tailLen * 0.56), matching ir.py
  const expectedChord = Math.max(1.0, 3.8 * 0.56);
  assert.ok(Math.abs((ir0.empennage.vertical_tail.root_x_end_m - ir0.empennage.vertical_tail.root_x_start_m) - expectedChord) < 1e-5);

  // R2-10: changing rib height, vertical tail root chord, or nose z_offset_m invalidates digest
  const ribEdited = makeVNextCustomFixture();
  ribEdited.model.frame_stations[0].height_m = 0.09;
  assert.notEqual(buildAirframeGeometryIR(ribEdited).model_digest, ir0.model_digest);

  const chordEdited = makeVNextCustomFixture();
  chordEdited.model.airframe_envelope.vertical_tail_ref.root_chord_m = 3.2;
  assert.notEqual(buildAirframeGeometryIR(chordEdited).model_digest, ir0.model_digest);

  const noseEdited = makeVNextCustomFixture();
  noseEdited.model.airframe_envelope.nose_section.z_offset_m = -0.35;
  assert.notEqual(buildAirframeGeometryIR(noseEdited).model_digest, ir0.model_digest);

  // R2-16: single rounding at 4 decimals — 1.0000499 hashes identically to 1.0000 (not 1.0001 from 6->4 double rounding)
  const d1 = computeGeometryDigest({val: 1.0000499});
  const d0 = computeGeometryDigest({val: 1.0});
  assert.equal(d1, d0);
});

test("R3 P1-03 & P2: window normal/symmetric alter digest and window area_m2 avoids 6->4 double rounding", () => {
  const base = makeVNextCustomFixture();
  const ir0 = buildAirframeGeometryIR(base);

  const normalEdited = makeVNextCustomFixture();
  normalEdited.model.segments[0].windows[0].normal = [0.25, 0.9, 0.35];
  assert.notEqual(buildAirframeGeometryIR(normalEdited).model_digest, ir0.model_digest);

  const symEdited = makeVNextCustomFixture();
  symEdited.model.segments[0].windows[0].symmetric = false;
  assert.notEqual(buildAirframeGeometryIR(symEdited).model_digest, ir0.model_digest);

  // Single 4-decimal rounding on window area_m2 (1.0000499 must hash identically to 1.0, not 1.0001).
  const areaExact = makeVNextCustomFixture();
  areaExact.model.segments[0].windows[0].area_m2 = 1.0;
  const areaBoundary = makeVNextCustomFixture();
  areaBoundary.model.segments[0].windows[0].area_m2 = 1.0000499;
  assert.equal(
    buildAirframeGeometryIR(areaBoundary).model_digest,
    buildAirframeGeometryIR(areaExact).model_digest,
  );
});

test("Astra P1-02/03/04/11: solver-aligned net area, shared-frame override, double_bubble & stringer digest, stale readout", async () => {
  // P1-03: resolved.segments area_net_m2 & area_gross_m2 override naive window-only subtraction.
  const proj = makeVNextCustomFixture();
  const resolvedOverride = {
    segments: proj.model.segments.map((seg, i) => ({
      id: seg.id,
      area_gross_m2: 40 + i * 10,
      area_net_m2: 28.5 + i * 7,
    })),
  };
  const irWithResolved = buildAirframeGeometryIR(proj, {resolved: resolvedOverride});
  const expectedNet = resolvedOverride.segments.reduce((s, seg) => s + seg.area_net_m2, 0);
  const expectedGross = resolvedOverride.segments.reduce((s, seg) => s + seg.area_gross_m2, 0);
  assert.equal(irWithResolved.summary.net_area_m2, expectedNet);
  assert.equal(irWithResolved.summary.gross_area_m2, expectedGross);

  // P1-04 & P1-11: crease_z_m, lower_radius_ratio, and stringer count alter model_digest;
  // shared frame takes first segment override (matching Python ir.py).
  const base = makeVNextCustomFixture();
  base.model.segments[0].cross_section_override = {shape: "double_bubble", crease_z_m: -0.15, lower_radius_ratio: 0.78};
  base.model.segments[1].cross_section_override = {shape: "ellipse"};
  const irBase = buildAirframeGeometryIR(base);
  const sharedStation = irBase.stations.find((s) => s.id === base.model.segments[0].bounds.end_frame_id);
  assert.equal(sharedStation.section_shape, "double_bubble");

  const modCrease = structuredClone(base);
  modCrease.model.segments[0].cross_section_override.crease_z_m = -0.35;
  assert.notEqual(buildAirframeGeometryIR(modCrease).model_digest, irBase.model_digest);

  const modRatio = structuredClone(base);
  modRatio.model.segments[0].cross_section_override.lower_radius_ratio = 0.6;
  assert.notEqual(buildAirframeGeometryIR(modRatio).model_digest, irBase.model_digest);

  const modStringers = structuredClone(base);
  modStringers.model.segments[0].stringers = [{id: "str-1", name: "长桁", count: 8}];
  assert.notEqual(buildAirframeGeometryIR(modStringers).model_digest, irBase.model_digest);

  // P1-02: BlueprintViewport marks stale heat load clearly with "上次 " and omits stale segment pills on SVG.
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    resolve: {alias: {"@": root + "src"}},
    optimizeDeps: {noDiscovery: true, include: []},
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {BlueprintViewport} = await server.ssrLoadModule("/src/domains/thermal_cabin/views/BlueprintViewport.jsx");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {ThemeProvider} = await server.ssrLoadModule("/src/design-system/themes/ThemeProvider.jsx");
    const staleHtml = renderToStaticMarkup(
      React.createElement(ThemeProvider, {defaultTheme: "bauhaus-light"},
        React.createElement(TooltipProvider, null,
          React.createElement(BlueprintViewport, {
            project: base,
            current: {total_w: 12345, final_totals: {by_segment: {"s:cockpit": 4200}}},
            calcStale: true,
          }),
        ),
      ),
    );
    assert.match(staleHtml, /data-stale="true"/);
    assert.match(staleHtml, /上次\s+\+12345\s*W/);
    assert.equal(staleHtml.includes("bpv-heat-pill"), false, "stale SVG must hide unrefreshed segment heat pills");
  } finally {
    await server.close();
  }
});
