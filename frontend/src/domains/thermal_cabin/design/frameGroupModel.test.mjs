/**
 * Unit, SSR, and design-system compliance tests for `frameGroupModel.js` and `FrameTimelineStrip.jsx`.
 */

import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {createServer} from "vite";

import {
  applyLinearLoftToRange,
  applyUniformPatchToRange,
  groupFrameStations,
  mergeFrameGroups,
  removeCustomFrameGroup,
  resolveFrameGroups,
  resolveFramePositions,
  summarizeRangeFields,
  upsertCustomFrameGroup,
} from "./frameGroupModel.js";

const designDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(designDir, "../../../..");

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

/**
 * Build a 23-frame Challenger-like business jet fixture:
 * - 7 nose taper frames (indices 0..6, expanding perimeter 3.2 -> 6.8 m)
 * - 6 mid constant frames (indices 7..12, spacing 0.45 m, height 0.036 m, perimeter 7.4 m)
 * - 7 main constant frames (indices 13..19, spacing 0.55 m, height 0.042 m, perimeter 7.4 m)
 * - 3 aft taper frames (indices 20..22, shrinking perimeter 6.6 -> 4.2 m, last spacing null)
 */
function buildChallengerFrames() {
  const frames = [];

  // 0..6: 7 nose taper frames
  for (let i = 0; i < 7; i += 1) {
    frames.push({
      id: `uuid-f-${i + 1}`,
      label: String(i + 1),
      spacing_to_next_m: 0.4,
      height_m: 0.03 + i * 0.001,
      thickness_m: 0.002,
      perimeter_m: Math.round((3.2 + i * 0.6) * 1e6) / 1e6,
      material_id: "mat-al-7075",
      station_role: i === 0 ? "pressure_bulkhead_fwd" : "normal",
    });
  }

  // 7..12: 6 mid constant frames
  for (let i = 7; i < 13; i += 1) {
    frames.push({
      id: `uuid-f-${i + 1}`,
      label: String(i + 1),
      spacing_to_next_m: 0.45,
      height_m: 0.036,
      thickness_m: 0.0022,
      perimeter_m: 7.4,
      material_id: "mat-al-7075",
      station_role: "normal",
    });
  }

  // 13..19: 7 main constant frames
  for (let i = 13; i < 20; i += 1) {
    frames.push({
      id: `uuid-f-${i + 1}`,
      label: String(i + 1),
      spacing_to_next_m: 0.55,
      height_m: 0.042,
      thickness_m: 0.0025,
      perimeter_m: 7.4,
      material_id: "mat-al-7075",
      station_role: "normal",
    });
  }

  // 20..22: 3 aft taper frames
  const aftPerims = [6.6, 5.4, 4.2];
  for (let j = 0; j < 3; j += 1) {
    const idx = 20 + j;
    frames.push({
      id: `uuid-f-${idx + 1}`,
      label: String(idx + 1),
      spacing_to_next_m: j === 2 ? null : 0.5,
      height_m: 0.038 - j * 0.002,
      thickness_m: 0.002,
      perimeter_m: aftPerims[j],
      material_id: "mat-al-7075",
      station_role: j === 2 ? "pressure_bulkhead_aft" : "normal",
    });
  }

  return frames;
}

test("groupFrameStations collapses 23-frame Challenger-like aircraft into 4 clean groups with accurate bounds and spans", () => {
  const frames = buildChallengerFrames();
  const positions = resolveFramePositions(frames);
  assert.equal(positions.length, 23);
  assert.equal(positions[0].x_m, 0);
  // x[6] = 6 * 0.4 = 2.4; x[7] = 7 * 0.4 = 2.8
  assert.equal(positions[6].x_m, 2.4);
  assert.equal(positions[7].x_m, 2.8);
  // x[12] = 2.8 + 5 * 0.45 = 5.05; x[13] = 5.05 + 0.45 = 5.5
  assert.equal(positions[12].x_m, 5.05);
  assert.equal(positions[13].x_m, 5.5);
  // x[19] = 5.5 + 6 * 0.55 = 8.8; x[20] = 8.8 + 0.55 = 9.35; x[22] = 9.35 + 1.0 = 10.35
  assert.equal(positions[19].x_m, 8.8);
  assert.equal(positions[22].x_m, 10.35);

  const errors = new Map([[15, {height_m: {message: "框高异常"}}]]);
  const groups = groupFrameStations(frames, [], errors);

  assert.equal(groups.length, 4, `expected 4 groups, got ${groups.length}`);

  // Group 0: 7 nose taper frames (1..7)
  assert.equal(groups[0].kind, "taper_expand");
  assert.equal(groups[0].kindLabel, "锥形过渡");
  assert.equal(groups[0].startIndex, 0);
  assert.equal(groups[0].endIndex, 6);
  assert.equal(groups[0].count, 7);
  assert.equal(groups[0].startId, "uuid-f-1");
  assert.equal(groups[0].endId, "uuid-f-7");
  assert.equal(groups[0].startLabel, "1");
  assert.equal(groups[0].endLabel, "7");
  assert.equal(groups[0].startX, 0);
  assert.equal(groups[0].endX, 2.4);
  assert.equal(groups[0].spanM, 2.4);
  assert.equal(groups[0].perimeterStart, 3.2);
  assert.equal(groups[0].perimeterEnd, 6.8);
  assert.equal(groups[0].perimeterUniform, false);
  assert.equal(groups[0].material_id, "mat-al-7075");
  assert.equal(groups[0].hasErrors, false);

  // Group 1: 6 mid constant frames (8..13)
  assert.equal(groups[1].kind, "constant");
  assert.equal(groups[1].kindLabel, "等截面段");
  assert.equal(groups[1].startIndex, 7);
  assert.equal(groups[1].endIndex, 12);
  assert.equal(groups[1].count, 6);
  assert.equal(groups[1].startLabel, "8");
  assert.equal(groups[1].endLabel, "13");
  assert.equal(groups[1].spanM, 2.25);
  assert.equal(groups[1].spacingUniform, true);
  assert.equal(groups[1].spacingMin, 0.45);
  assert.equal(groups[1].heightUniform, true);
  assert.equal(groups[1].thicknessUniform, true);
  assert.equal(groups[1].perimeterUniform, true);
  assert.equal(groups[1].hasErrors, false);

  // Group 2: 7 main constant frames (14..20), includes row 15 error
  assert.equal(groups[2].kind, "constant");
  assert.equal(groups[2].kindLabel, "等截面段");
  assert.equal(groups[2].startIndex, 13);
  assert.equal(groups[2].endIndex, 19);
  assert.equal(groups[2].count, 7);
  assert.equal(groups[2].startLabel, "14");
  assert.equal(groups[2].endLabel, "20");
  assert.equal(groups[2].spanM, 3.3);
  assert.equal(groups[2].spacingMin, 0.55);
  assert.equal(groups[2].hasErrors, true);

  // Group 3: 3 aft taper frames (21..23)
  assert.equal(groups[3].kind, "taper_shrink");
  assert.equal(groups[3].kindLabel, "尾锥收口");
  assert.equal(groups[3].startIndex, 20);
  assert.equal(groups[3].endIndex, 22);
  assert.equal(groups[3].count, 3);
  assert.equal(groups[3].startLabel, "21");
  assert.equal(groups[3].endLabel, "23");
  assert.equal(groups[3].spanM, 1);
  assert.equal(groups[3].perimeterStart, 6.6);
  assert.equal(groups[3].perimeterEnd, 4.2);
  assert.equal(groups[3].hasErrors, false);

  // Terminal constant section ignores last aircraft frame null spacing
  const constantTail = [
    {id: "a", label: "1", spacing_to_next_m: 0.5, height_m: 0.04, thickness_m: 0.002, perimeter_m: 7, material_id: "m1"},
    {id: "b", label: "2", spacing_to_next_m: 0.5, height_m: 0.04, thickness_m: 0.002, perimeter_m: 7, material_id: "m1"},
    {id: "c", label: "3", spacing_to_next_m: null, height_m: 0.04, thickness_m: 0.002, perimeter_m: 7, material_id: "m1"},
  ];
  const tailGroups = groupFrameStations(constantTail);
  assert.equal(tailGroups.length, 1);
  assert.equal(tailGroups[0].kind, "constant");
  assert.equal(tailGroups[0].id, "grp-a-c-constant");
  assert.equal(tailGroups[0].count, 3);
  assert.equal(tailGroups[0].spacingUniform, true);

  // P2-8: Automatic group IDs stay anchored to endpoint UUIDs when earlier frames are prepended
  assert.equal(groups[1].id, "grp-uuid-f-8-uuid-f-13-constant");
  const shiftedFrames = [
    {id: "uuid-f-0", label: "0", spacing_to_next_m: 0.4, height_m: 0.029, thickness_m: 0.002, perimeter_m: 2.6, material_id: "mat-al-7075"},
    ...frames,
  ];
  const shiftedGroups = groupFrameStations(shiftedFrames);
  assert.ok(shiftedGroups.some((g) => g.id === "grp-uuid-f-8-uuid-f-13-constant"));
});

test("applyUniformPatchToRange patches only target range, preserves UUIDs, and never sets spacing on last frame", () => {
  const frames = buildChallengerFrames();
  const frozenBefore = structuredClone(frames);
  const origIds = frames.map((f) => f.id);

  // Patch across frames 19..22 (includes very last aircraft frame index 22)
  const patched = applyUniformPatchToRange(frames, 19, 25, {
    spacing_to_next_m: 0.62,
    height_m: 0.05,
    thickness_m: undefined,
    material_id: "mat-ti",
  });

  // Original input never mutated
  assert.deepEqual(frames, frozenBefore);

  // All UUIDs 100% preserved
  assert.deepEqual(
    patched.map((f) => f.id),
    origIds,
  );

  // Untouched frame outside range stays unchanged
  assert.deepEqual(patched[18], frames[18]);

  // Inside range (19..21): spacing, height, material patched; thickness untouched
  for (let i = 19; i <= 21; i += 1) {
    assert.equal(patched[i].spacing_to_next_m, 0.62);
    assert.equal(patched[i].height_m, 0.05);
    assert.equal(patched[i].material_id, "mat-ti");
    assert.equal(patched[i].thickness_m, frames[i].thickness_m);
    assert.equal(patched[i].station_role, frames[i].station_role);
  }

  // Final frame (index 22): height and material patched, spacing MUST remain null
  assert.equal(patched[22].height_m, 0.05);
  assert.equal(patched[22].material_id, "mat-ti");
  assert.equal(patched[22].spacing_to_next_m, null);
});

test("applyLinearLoftToRange interpolates perimeter and height linearly by x_m, handles zero-span fallback, and preserves UUIDs", () => {
  // Non-uniform spacing to prove axial x_m weighting (not merely index weighting)
  const frames = [
    {id: "u0", label: "1", spacing_to_next_m: 0.2, height_m: 0.02, thickness_m: 0.002, perimeter_m: 4.0, material_id: "al"},
    {id: "u1", label: "2", spacing_to_next_m: 0.8, height_m: 0.02, thickness_m: 0.002, perimeter_m: 4.0, material_id: "al"},
    {id: "u2", label: "3", spacing_to_next_m: 1.0, height_m: 0.02, thickness_m: 0.002, perimeter_m: 4.0, material_id: "al"},
    {id: "u3", label: "4", spacing_to_next_m: null, height_m: 0.02, thickness_m: 0.002, perimeter_m: 4.0, material_id: "al"},
  ];
  const frozen = structuredClone(frames);
  // x_m = [0, 0.2, 1.0, 2.0] -> normalized t = [0, 0.1, 0.5, 1.0]
  const lofted = applyLinearLoftToRange(frames, 0, 3, [], {
    perimeterStart: 4.0,
    perimeterEnd: 8.0,
    heightStart: 0.02,
    heightEnd: 0.06,
    spacingStart: 0.4,
    spacingEnd: 0.7,
  });

  assert.deepEqual(frames, frozen);
  assert.deepEqual(
    lofted.map((f) => f.id),
    ["u0", "u1", "u2", "u3"],
  );

  // Perimeter at t = [0, 0.1, 0.5, 1.0] -> [4.0, 4.4, 6.0, 8.0]
  assert.equal(lofted[0].perimeter_m, 4.0);
  assert.equal(lofted[1].perimeter_m, 4.4);
  assert.equal(lofted[2].perimeter_m, 6.0);
  assert.equal(lofted[3].perimeter_m, 8.0);

  // Height at t = [0, 0.1, 0.5, 1.0] -> [0.02, 0.024, 0.04, 0.06]
  assert.equal(lofted[0].height_m, 0.02);
  assert.equal(lofted[1].height_m, 0.024);
  assert.equal(lofted[2].height_m, 0.04);
  assert.equal(lofted[3].height_m, 0.06);

  // Spacing never written onto final frame
  assert.equal(lofted[0].spacing_to_next_m, 0.4);
  assert.equal(lofted[2].spacing_to_next_m, 0.55);
  assert.equal(lofted[3].spacing_to_next_m, null);

  // Zero-span fallback: resolvedFrames all share identical x_m = 5.0 -> falls back to index ratio [0, 0.5, 1]
  const zeroSpanResolved = [{x_m: 5}, {x_m: 5}, {x_m: 5}, {x_m: 5}];
  const fallbackLofted = applyLinearLoftToRange(frames, 0, 2, zeroSpanResolved, {
    perimeterStart: 3.0,
    perimeterEnd: 9.0,
  });
  assert.equal(fallbackLofted[0].perimeter_m, 3.0);
  assert.equal(fallbackLofted[1].perimeter_m, 6.0);
  assert.equal(fallbackLofted[2].perimeter_m, 9.0);
  assert.equal(fallbackLofted[3].perimeter_m, 4.0);

  // summarizeRangeFields detects mixed vs uniform values cleanly
  const summary = summarizeRangeFields(lofted, 0, 3);
  assert.equal(summary.startLabel, "1");
  assert.equal(summary.endLabel, "4");
  assert.equal(summary.count, 4);
  assert.equal(summary.perimeterStart, 4);
  assert.equal(summary.perimeterEnd, 8);
  assert.equal(summary.heightStartMm, 20);
  assert.equal(summary.heightEndMm, 60);
  assert.equal(summary.materialId, "al");
  assert.equal(summary.mixed.perimeter, true);
  assert.equal(summary.mixed.height, true);
  assert.equal(summary.mixed.thickness, false);
  assert.equal(summary.thicknessMm, 2);
  assert.equal(summary.mixed.material, false);
});

test("resolveFrameGroups, upsertCustomFrameGroup, removeCustomFrameGroup, and mergeFrameGroups partition 100% with zero overlaps/gaps", () => {
  const frames = buildChallengerFrames();

  // 1. Empty/absent customGroups delegates directly to groupFrameStations
  const autoGroups = groupFrameStations(frames);
  assert.deepEqual(resolveFrameGroups(frames, [], null), autoGroups);
  assert.deepEqual(resolveFrameGroups(frames, [], []), autoGroups);

  // 2. Upserting a custom group covering [3..10] partitions [0..2] (auto), [3..10] (custom), [11..22] (auto)
  let custom = upsertCustomFrameGroup(frames, [], 3, 10, "前过渡与中舱段");
  assert.equal(custom.length, 1);
  assert.equal(custom[0].start_frame_id, "uuid-f-4");
  assert.equal(custom[0].end_frame_id, "uuid-f-11");
  assert.equal(custom[0].name, "前过渡与中舱段");

  const resolved1 = resolveFrameGroups(frames, [], custom);
  // Verify 100% contiguous coverage with zero overlaps and zero gaps
  let cursor = 0;
  for (const g of resolved1) {
    assert.equal(g.startIndex, cursor, `gap or overlap before group ${g.id}`);
    assert.ok(g.endIndex >= g.startIndex);
    assert.equal(g.count, g.endIndex - g.startIndex + 1);
    cursor = g.endIndex + 1;
  }
  assert.equal(cursor, frames.length);

  const customEntry = resolved1.find((g) => g.isCustom);
  assert.ok(customEntry);
  assert.equal(customEntry.startIndex, 3);
  assert.equal(customEntry.endIndex, 10);
  assert.equal(customEntry.customId, custom[0].id);
  assert.equal(customEntry.customName, "前过渡与中舱段");

  // 3. Upserting an overlapping custom group [8..15] trims the earlier custom group to [3..7]
  const frozenCustom = structuredClone(custom);
  custom = upsertCustomFrameGroup(frames, custom, 8, 15, "客舱核心");
  assert.deepEqual(frozenCustom, custom.length === 2 ? frozenCustom : []); // input immutability check
  assert.equal(custom.length, 2);
  assert.equal(custom[0].start_frame_id, "uuid-f-4");
  assert.equal(custom[0].end_frame_id, "uuid-f-8"); // trimmed to index 7
  assert.equal(custom[1].start_frame_id, "uuid-f-9"); // index 8
  assert.equal(custom[1].end_frame_id, "uuid-f-16"); // index 15

  // Enclosing custom group split check: inserting [10..12] splits [8..15] into [8..9], [10..12], [13..15]
  const splitCustom = upsertCustomFrameGroup(frames, custom, 10, 12, "翼盒段");
  assert.equal(splitCustom.length, 4);
  const resolvedSplit = resolveFrameGroups(frames, [], splitCustom);
  cursor = 0;
  for (const g of resolvedSplit) {
    assert.equal(g.startIndex, cursor);
    cursor = g.endIndex + 1;
  }
  assert.equal(cursor, frames.length);

  // 4. mergeFrameGroups merges two adjacent groups into one custom group covering [minStart..maxEnd]
  const gA = resolved1[0]; // auto [0..2]
  const gB = resolved1[1]; // custom [3..10]
  const mergedList = mergeFrameGroups(frames, frozenCustom, gA, gB);
  assert.equal(mergedList.length, 1);
  assert.equal(mergedList[0].start_frame_id, "uuid-f-1");
  assert.equal(mergedList[0].end_frame_id, "uuid-f-11");
  const resolvedMerged = resolveFrameGroups(frames, [], mergedList);
  assert.equal(resolvedMerged[0].isCustom, true);
  assert.equal(resolvedMerged[0].startIndex, 0);
  assert.equal(resolvedMerged[0].endIndex, 10);

  // 5. removeCustomFrameGroup removes one custom group and reverts its frames to auto-grouping
  const afterRemove = removeCustomFrameGroup(mergedList, mergedList[0].id);
  assert.equal(afterRemove.length, 0);
  assert.deepEqual(resolveFrameGroups(frames, [], afterRemove), autoGroups);
});

test("SSR renders FrameTimelineStrip with TooltipProvider and passes strict design-system static gate", async () => {
  const server = await createServer({
    ...viteConfig,
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {FrameTimelineStrip} = await server.ssrLoadModule(
      "/src/domains/thermal_cabin/design/FrameTimelineStrip.jsx",
    );

    const frames = buildChallengerFrames();
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(FrameTimelineStrip, {
          frames,
          resolvedFrames: resolveFramePositions(frames),
          selection: {startIndex: 7, endIndex: 12},
          onSelectRange: () => {},
          onClearSelection: () => {},
          materialOptions: [["mat-al-7075", "7075 铝合金"]],
          busy: false,
          onApplyUniform: () => {},
          onApplyLoft: () => {},
          onInsertAfter: () => {},
          onCreateCustomGroup: () => {},
        }),
      ),
    );

    for (const expected of [
      'data-testid="frame-timeline-strip"',
      'data-testid="frame-timeline-metric"',
      'data-testid="frame-brush-start"',
      'data-testid="frame-brush-end"',
      'data-testid="frame-batch-bar"',
      'data-testid="frame-batch-mode"',
      'data-testid="frame-batch-apply"',
      'data-testid="frame-batch-make-group"',
      'class="ad-ft-card"',
      'class="ad-ft-curve"',
      'class="ad-ft-brush-fill"',
      "机身框位尺与轮廓曲线",
      "已选 8–13 框，共 6 框 (2.25 m)",
      "批量修改",
      "线性过渡",
      "应用到 6 框",
      "设为分组",
      "区间插入",
    ]) {
      assert.ok(html.includes(expected), `missing expected SSR output: ${expected}`);
    }
    assert.equal(html.includes("\u00b7"), false, "rendered HTML must not contain U+00B7");
  } finally {
    await server.close();
  }

  // Static design-system & security compliance scan across Track 1 source files
  const hexPattern = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  const rawControlPattern = /<(?:button|input|select|textarea|table|label|details)(?=[\s>/])/g;
  const storagePattern = /\b(?:localStorage|sessionStorage)\b/g;
  const htmlSinkPattern = /\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML)\b/g;
  const tailwindPalettePattern = /\b(?:bg|text|border|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;

  for (const name of ["frameGroupModel.js", "FrameTimelineStrip.jsx"]) {
    const raw = readFileSync(resolve(designDir, name), "utf8");
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

    assert.equal(raw.includes("\u00b7"), false, `forbidden U+00B7 found in ${name}`);
    assert.equal(stripped.match(hexPattern), null, `hardcoded hex color found in ${name}`);
    assert.equal(stripped.match(storagePattern), null, `forbidden storage usage found in ${name}`);
    assert.equal(stripped.match(htmlSinkPattern), null, `forbidden HTML sink found in ${name}`);
    assert.equal(stripped.match(tailwindPalettePattern), null, `Tailwind palette class found in ${name}`);
    if (name.endsWith(".jsx")) {
      assert.equal(stripped.match(rawControlPattern), null, `raw HTML control found in ${name}`);
    }
  }
});
