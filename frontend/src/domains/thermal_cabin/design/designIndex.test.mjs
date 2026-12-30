import test from "node:test";
import assert from "node:assert/strict";
import {put, resolveEditor} from "../editor/editorModel.js";
import {
  indexVNextParameters,
  searchVNextParameters,
  suggestVariantName,
  summarizeDesignChanges,
} from "./designIndex.js";

function sampleModel() {
  return {
    model_version: "vnext-1",
    id: "handoff-cabin-20261220",
    name: "座舱结构基准机",
    revision: 1,
    reference_datum_m: 0,
    floor_enabled: true,
    zones: [
      {id: "cockpit", name: "驾驶舱", default_temp_c: 24, group: "cockpit"},
      {id: "cabin", name: "客舱", default_temp_c: 24, group: "cabin"},
    ],
    thermal_defaults: {
      skin_thickness_m: 0.0015,
      skin_conductivity_w_m_k: 120.8,
      insulation_thickness_m: 0.0508,
      insulation_conductivity_w_m_k: 0.038,
      liner_thickness_m: 0.003,
      liner_conductivity_w_m_k: 0.24,
      cabin_convection_mode: "direct",
      cabin_h_w_m2_k: 12.354,
      cabin_velocity_m_s: 0.3,
      emissivity_hot: 0.93,
      emissivity_cold: 0.9,
    },
    materials: [
      {id: "aluminium", name: "铝合金", conductivity_w_m_k: 120.8},
      {id: "insulation", name: "玻璃纤维棉", conductivity_w_m_k: 0.038},
    ],
    solar_policy: {mode: "max_projection", azimuth_deg: 0, elevation_deg: 0},
    frame_stations: [
      {id: "f-4", label: "4", order: 0, spacing_to_next_m: 0.45, height_m: 0.06, thickness_m: 0.0014, perimeter_m: 7.4},
      {id: "f-5", label: "5", order: 1, spacing_to_next_m: 0, height_m: 0.06, thickness_m: 0.0014, perimeter_m: 7.4},
    ],
    partitions: [
      {id: "B4", name: "4 框端隔板", area_m2: 2.86, insulation_m: 0.0508},
    ],
    segments: [
      {
        id: "seg-1",
        name: "驾驶舱段",
        zone_id: "cockpit",
        skin_area: {basis: "opaque_given", value_m2: 12.5},
        stringers: [{id: "st-1", name: "典型长桁", count: 16, height_m: 0.025}],
        wall: {
          rib: {
            clearance_m: 0.0872,
            skin: {thickness_m: 0.0015, conductivity_w_m_k: 120.8},
            insulation: {thickness_m: 0.0508, conductivity_w_m_k: 0.038},
            liner: {thickness_m: 0.003, conductivity_w_m_k: 0.24},
          },
          net_skin: {
            clearance_m: 0.0872,
            skin: {thickness_m: 0.0015, conductivity_w_m_k: 120.8},
            insulation: {thickness_m: 0.0508, conductivity_w_m_k: 0.038},
            liner: {thickness_m: 0.003, conductivity_w_m_k: 0.24},
          },
        },
        floor: {enabled: true, area_m2: 9.2, method: "specified_u", specified_u_w_m2_k: 0.8},
        windows: [{id: "w-1", name: "主风挡", count: 2, area_m2: 0.55, u_w_m2_k: 3.1, transmittance: 0.72}],
      },
    ],
    internal_loads: [
      {zone_id: "cockpit", people_count: 2, per_person_w: 95, equipment_w: 0},
      {zone_id: "cockpit", people_count: 0, per_person_w: 0, equipment_w: 800},
    ],
  };
}

test("indexVNextParameters and searchVNextParameters match Chinese labels and physics symbols", () => {
  const base = sampleModel();
  const {entries, changedEntries} = indexVNextParameters(base, base);
  assert.ok(entries.length > 25, `expected rich index, got ${entries.length}`);
  assert.equal(changedEntries.length, 0);

  const bySymbol = searchVNextParameters(entries, "lambda");
  assert.ok(bySymbol.some((e) => e.path === "model.thermal_defaults.insulation_conductivity_w_m_k"));

  const byChinese = searchVNextParameters(entries, "风挡 透射");
  assert.equal(byChinese.length, 1);
  assert.equal(byChinese[0].path, "model.segments.0.windows.0.transmittance");
  assert.equal(byChinese[0].tabId, "floor_glazing");
});

test("summarizeDesignChanges and suggestVariantName detect scalar and topology edits cleanly", () => {
  const base = sampleModel();
  const edited = structuredClone(base);
  edited.thermal_defaults.insulation_thickness_m = 0.065;
  edited.frame_stations.push(
    {id: "f-6", label: "6", order: 2, spacing_to_next_m: 0.45, height_m: 0.06, thickness_m: 0.0014, perimeter_m: 7.4},
    {id: "f-7", label: "7", order: 3, spacing_to_next_m: 0, height_m: 0.06, thickness_m: 0.0014, perimeter_m: 7.4},
  );

  const summary = summarizeDesignChanges(edited, base);
  assert.equal(summary.topologyChanged, true);
  assert.ok(summary.chips.some((c) => c.includes("+2 隔框")));
  assert.ok(summary.chips.some((c) => c.includes("50.8 -> 65 mm")));

  const name = suggestVariantName("座舱结构基准机", edited, base);
  assert.ok(name.includes("座舱结构基准机"));
  assert.ok(name.includes("+2框"));
  assert.ok(!name.includes("\u00b7"), "must not contain U+00B7 middle dot");
});

test("Astra R2 P2-01: cross-mode floor adjacent revert restores mode + temp atomically without orphan fixed_temp_c error", () => {
  for (const baseMode of ["wingbox", "ambient"]) {
    const baseModel = sampleModel();
    baseModel.stringer_stations = [];
    baseModel.segments[0].bounds = {start_frame_id: "f-4", end_frame_id: "f-5", coverage: "full"};
    baseModel.segments[0].floor = {
      enabled: true,
      area_m2: 9.2,
      method: "specified_u",
      specified_u_w_m2_k: 0.8,
      position: {mode: "height", height_m: -0.4},
      adjacent: {kind: "external", label: baseMode === "wingbox" ? "中央翼盒" : "货舱", temp_mode: baseMode},
    };
    const baseProject = {model: baseModel};

    // Sanity-check: deleting fixed_temp_c alone while keeping temp_mode="fixed" triggers validation error
    const brokenOrphan = put(baseProject, "model.segments.0.floor.adjacent.temp_mode", "fixed");
    assert.ok(
      resolveEditor(brokenOrphan).diagnostics.some((iss) => iss.path === "model.segments.0.floor.adjacent.fixed_temp_c"),
      "sanity: fixed mode without fixed_temp_c triggers validation error",
    );

    // Switch wingbox/ambient -> fixed and enter -15 C
    let draftProject = put(baseProject, "model.segments.0.floor.adjacent.temp_mode", "fixed");
    draftProject = put(draftProject, "model.segments.0.floor.adjacent.fixed_temp_c", -15);

    const diffBefore = indexVNextParameters(draftProject.model, baseModel);
    const modeItem = diffBefore.changedEntries.find((e) => e.path === "model.segments.0.floor.adjacent.temp_mode");
    const tempItem = diffBefore.changedEntries.find((e) => e.path === "model.segments.0.floor.adjacent.fixed_temp_c");
    assert.ok(modeItem && modeItem.canRevert, `temp_mode diff must be tracked for baseline ${baseMode}`);
    assert.ok(tempItem && tempItem.canRevert, `fixed_temp_c diff must be tracked for baseline ${baseMode}`);
    assert.equal(tempItem.revertPath, "model.segments.0.floor.adjacent", "cross-mode revert targets full floor.adjacent");

    // Reverting fixed_temp_c restores original temp_mode and clears fixed_temp_c atomically
    const reverted = put(draftProject, tempItem.revertPath ?? tempItem.path, structuredClone(tempItem.revertValue));
    assert.equal(reverted.model.segments[0].floor.adjacent.temp_mode, baseMode);
    assert.equal(reverted.model.segments[0].floor.adjacent.fixed_temp_c, undefined);
    const diffAfter = indexVNextParameters(reverted.model, baseModel);
    assert.equal(diffAfter.changedEntries.length, 0, "all diffs clear to zero after cross-mode revert");
    const validation = resolveEditor(reverted);
    assert.equal(
      validation.diagnostics.some((iss) => iss.path.includes("floor.adjacent")),
      false,
      "no hidden floor.adjacent validation error after cross-mode revert",
    );
  }

  // Same-mode fixed -> fixed revert restores only fixed_temp_c scalar
  const fixedBase = sampleModel();
  fixedBase.segments[0].floor = {
    enabled: true,
    area_m2: 9.2,
    method: "specified_u",
    specified_u_w_m2_k: 0.8,
    position: {mode: "height", height_m: -0.4},
    adjacent: {kind: "external", label: "货舱", temp_mode: "fixed", fixed_temp_c: 12},
  };
  const fixedDraft = put({model: fixedBase}, "model.segments.0.floor.adjacent.fixed_temp_c", -15);
  const diffFixed = indexVNextParameters(fixedDraft.model, fixedBase);
  const tempOnly = diffFixed.changedEntries.find((e) => e.path === "model.segments.0.floor.adjacent.fixed_temp_c");
  assert.ok(tempOnly && tempOnly.canRevert && !tempOnly.revertPath, "same-mode fixed revert targets only fixed_temp_c");
  const revertedFixed = put(fixedDraft, tempOnly.path, tempOnly.baseValue);
  assert.equal(revertedFixed.model.segments[0].floor.adjacent.temp_mode, "fixed");
  assert.equal(revertedFixed.model.segments[0].floor.adjacent.fixed_temp_c, 12);
  assert.equal(indexVNextParameters(revertedFixed.model, fixedBase).changedEntries.length, 0);
});
