/**
 * Comprehensive verification suite for Wave 2 Track B:
 *   - Bit-level parity between `scenarioPhysics.js` and backend `atmosphere.py`
 *   - Full 82-case handoff envelope parity check
 *   - Eq. (9) polynomial <1000 m fallback warning & 7620 m step to 0.18
 *   - Strict lumped `f=0.18` check (never double-multiplied by 0.2)
 *   - 4-unit speed round-trip conversion accuracy < 1e-9
 *   - Deterministic batch generator tests (82 cases, profiles, split f, merge modes)
 *   - Static design-system purity scan on all new files (0 raw HTML controls, 0 hex)
 */

import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

import {
  CELSIUS_ZERO_K,
  DEFAULT_LUMPED_RECOVERY_F,
  F_TABLE,
  SPEED_MODES,
  isaTemperatureC,
  machToSpeed,
  pressureAtAltitudePa,
  recoveryFactorPoly,
  recoveryFactorTable,
  resolveOperatingPoint,
  speedToMach,
} from "./scenarioPhysics.js";
import {
  HANDOFF_PRESETS,
  MACH_PROFILES,
  generateHandoffScenarios,
  summarizeGeneratedScenarios,
} from "./scenarioGenerator.js";
import {joinScenarios} from "../../workflow/envelopeModel.js";
import {parseScenarioCsv, serializeScenarioCsv} from "../../workflow/scenarioCsv.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../../../..");

/** Locate the project Python interpreter for backend parity verification. */
function findPython() {
  const venvWin = resolve(repoRoot, ".venv/Scripts/python.exe");
  if (existsSync(venvWin)) return venvWin;
  const venvPosix = resolve(repoRoot, ".venv/bin/python");
  if (existsSync(venvPosix)) return venvPosix;
  return "python";
}

/** Run a short Python snippet returning JSON from backend `atmosphere.py`. */
function runBackendJson(script, payload) {
  const python = findPython();
  const stdout = execFileSync(python, ["-c", script], {
    cwd: repoRoot,
    env: {...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1"},
    input: JSON.stringify(payload ?? {}),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

/** Assert two floats match within tolerance. */
function assertClose(actual, expected, tol = 1e-12, label = "") {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ""}expected ${expected}, got ${actual} (diff=${Math.abs(actual - expected)}, tol=${tol})`,
  );
}

test("default handoff generator produces exact 82 scenarios matching backend Python", () => {
  const jsRows = generateHandoffScenarios();
  assert.equal(jsRows.length, 82);
  assert.equal(jsRows.filter((r) => r.mode === "ground").length, 30);
  assert.equal(jsRows.filter((r) => r.mode === "flight").length, 52);

  // Determinism check
  const jsRowsAgain = generateHandoffScenarios();
  assert.deepEqual(jsRows, jsRowsAgain);

  // Backend parity check
  const pyRows = runBackendJson(
    "import json; from temperature_load.domains.thermal_cabin.atmosphere import generate_handoff_envelope_scenarios; print(json.dumps(generate_handoff_envelope_scenarios(), ensure_ascii=False))",
  );
  assert.equal(pyRows.length, 82);
  for (let i = 0; i < 82; i += 1) {
    assert.deepEqual(jsRows[i], pyRows[i], `row ${i} (${jsRows[i].id}) diverged from Python generator`);
  }
});

test("resolveOperatingPoint matches backend atmosphere.py bit-for-bit across all 82 cases", () => {
  const scenarios = generateHandoffScenarios();
  const pyResults = runBackendJson(
    "import json, sys; from temperature_load.domains.thermal_cabin.atmosphere import resolve_operating_point; rows = json.load(sys.stdin); print(json.dumps([resolve_operating_point(r) for r in rows], ensure_ascii=False))",
    scenarios,
  );

  assert.equal(pyResults.length, 82);
  const numericFields = [
    "altitude_m",
    "ambient_c",
    "isa_temp_c",
    "isa_delta_c",
    "pressure_pa",
    "speed_of_sound_ms",
    "speed_value",
    "mach",
    "tas_ms",
    "tas_kmh",
    "tas_kt",
    "recovery_factor_effective",
    "r_equiv",
    "skin_c",
    "solar_irradiance_w_m2",
  ];

  for (let i = 0; i < 82; i += 1) {
    const js = resolveOperatingPoint(scenarios[i]);
    const py = pyResults[i];
    assert.equal(js.mode, py.mode, `${scenarios[i].id} mode`);
    assert.equal(js.recovery_factor_source, py.recovery_factor_source, `${scenarios[i].id} rf source`);
    assert.equal(js.skin_source, py.skin_source, `${scenarios[i].id} skin source`);
    assert.equal(js.solar_source, py.solar_source, `${scenarios[i].id} solar source`);
    assert.deepEqual(js.warnings, py.warnings, `${scenarios[i].id} warnings`);

    for (const field of numericFields) {
      assertClose(js[field], py[field], 1e-11, `${scenarios[i].id}.${field}`);
    }

    // Alias field consistency
    assertClose(js.T_env_c, js.ambient_c, 0, `${scenarios[i].id}.T_env_c`);
    assertClose(js.T_skin_c, js.skin_c, 0, `${scenarios[i].id}.T_skin_c`);
    assertClose(js.p_h_pa, js.pressure_pa, 0, `${scenarios[i].id}.p_h_pa`);
    assertClose(js.q_solar_w_m2, js.solar_irradiance_w_m2, 0, `${scenarios[i].id}.q_solar_w_m2`);
    assertClose(js.speed_of_sound_m_s, js.speed_of_sound_ms, 0, `${scenarios[i].id}.speed_of_sound_m_s`);
  }
});

test("fixed recovery factor f=0.18 never double-multiplies by 0.2", () => {
  const scenario = {
    mode: "flight",
    altitude_m: 8000,
    ambient_c: -37.0,
    speed_mode: "mach",
    speed_value: 0.79,
    recovery_factor_mode: "fixed",
    recovery_factor: 0.18,
  };
  const js = resolveOperatingPoint(scenario);
  const expectedSkin = (-37.0 + CELSIUS_ZERO_K) * (1.0 + 0.18 * 0.79 * 0.79) - CELSIUS_ZERO_K;
  const wrongDoubleMul = (-37.0 + CELSIUS_ZERO_K) * (1.0 + 0.18 * 0.2 * 0.79 * 0.79) - CELSIUS_ZERO_K;

  assertClose(js.recovery_factor_effective, DEFAULT_LUMPED_RECOVERY_F, 1e-15);
  assertClose(js.r_equiv, 0.9, 1e-15);
  assertClose(js.T_skin_c, expectedSkin, 1e-12);
  assert.ok(Math.abs(js.T_skin_c - wrongDoubleMul) > 20, "must never double-multiply f by 0.2");

  const py = runBackendJson(
    "import json, sys; from temperature_load.domains.thermal_cabin.atmosphere import resolve_operating_point; print(json.dumps(resolve_operating_point(json.load(sys.stdin)), ensure_ascii=False))",
    scenario,
  );
  assertClose(js.T_skin_c, py.skin_c, 1e-12);
  assertClose(js.r_equiv, py.r_equiv, 1e-12);
});

test("recoveryFactorPoly handles <1000 m fallback warning, [1000, 7620) polynomial, and >=7620 m step", () => {
  const low = recoveryFactorPoly(500);
  assertClose(low.value, recoveryFactorTable(500), 1e-12);
  assert.equal(low.source, "handoff_table_fallback");
  assert.equal(low.warnings.length, 1);
  assert.match(low.warnings[0], /低于式\(9\)适用下限 1000 m/);

  // Mid altitudes match Python Eq. (9) polynomial
  const testAlts = [-115, 0, 500, 1000, 2500, 4500, 7000, 7619.9, 7620, 8000, 12000];
  const pyPoly = runBackendJson(
    "import json, sys; from temperature_load.domains.thermal_cabin.atmosphere import recovery_factor_poly; alts = json.load(sys.stdin); print(json.dumps([recovery_factor_poly(a) for a in alts], ensure_ascii=False))",
    testAlts,
  );
  testAlts.forEach((alt, i) => {
    const js = recoveryFactorPoly(alt);
    assertClose(js.value, pyPoly[i][0], 1e-12, `poly(${alt})`);
    assert.deepEqual(js.warnings, pyPoly[i][1], `poly warnings(${alt})`);
  });

  // Table step at 7620 m and lower clamp at -0.305 m
  assertClose(recoveryFactorTable(-10), F_TABLE[0][1], 1e-12);
  assertClose(recoveryFactorTable(7620), 0.18, 1e-12);
  assertClose(recoveryFactorTable(9000), 0.18, 1e-12);
});

test("speedToMach and machToSpeed round-trip across all four units with error < 1e-9", () => {
  const temps = [-70, -37, 0, 15, 50];
  const machs = [0, 0.2, 0.55, 0.79, 1.15];
  for (const temp of temps) {
    for (const mach of machs) {
      for (const mode of SPEED_MODES) {
        const speed = machToSpeed(mach, mode, temp);
        const back = speedToMach(speed, mode, temp);
        assertClose(back, mach, 1e-12, `round-trip ${mode} T=${temp} M=${mach}`);
      }
    }
  }

  // Also verify resolveOperatingPoint parity for tas_ms / tas_kmh / tas_kt and isa_offset
  const mixedScenarios = [
    {mode: "flight", altitude_m: 8000, ambient_mode: "isa_offset", isa_delta_c: 15, speed_mode: "tas_kt", speed_value: 460, recovery_factor_mode: "handoff_poly"},
    {mode: "flight", altitude_m: 500, ambient_c: 20, speed_mode: "tas_kmh", speed_value: 450, recovery_factor_mode: "handoff_poly"},
    {mode: "flight", altitude_m: 16500, ambient_mode: "isa_offset", isa_delta_c: 0, speed_mode: "tas_ms", speed_value: 230, recovery_factor_mode: "fixed", recovery_factor: 0.2},
    {mode: "ground", altitude_m: 0, ambient_c: 40, cold: false, skin_mode: "ambient", solar_irradiance_w_m2: 950},
    {mode: "ground", altitude_m: 1000, ambient_c: 20, cold: false, skin_mode: "specified", skin_c: 58.5},
  ];
  const pyMixed = runBackendJson(
    "import json, sys; from temperature_load.domains.thermal_cabin.atmosphere import resolve_operating_point; print(json.dumps([resolve_operating_point(r) for r in json.load(sys.stdin)], ensure_ascii=False))",
    mixedScenarios,
  );
  mixedScenarios.forEach((sc, i) => {
    const js = resolveOperatingPoint(sc);
    const py = pyMixed[i];
    assertClose(js.mach, py.mach, 1e-12, `mixed[${i}].mach`);
    assertClose(js.tas_ms, py.tas_ms, 1e-11, `mixed[${i}].tas_ms`);
    assertClose(js.tas_kmh, py.tas_kmh, 1e-10, `mixed[${i}].tas_kmh`);
    assertClose(js.tas_kt, py.tas_kt, 1e-10, `mixed[${i}].tas_kt`);
    assertClose(js.T_env_c, py.ambient_c, 1e-12, `mixed[${i}].T_env_c`);
    assertClose(js.T_skin_c, py.skin_c, 1e-12, `mixed[${i}].T_skin_c`);
    assertClose(js.p_h_pa, py.pressure_pa, 1e-9, `mixed[${i}].p_h_pa`);
    assertClose(js.q_solar_w_m2, py.solar_irradiance_w_m2, 1e-12, `mixed[${i}].q_solar_w_m2`);
    assert.deepEqual(js.warnings, py.warnings, `mixed[${i}].warnings`);
  });

  // Explicit ISA & pressure sanity checks
  assertClose(isaTemperatureC(0), 15.0, 1e-12);
  assertClose(isaTemperatureC(11000), -56.5, 1e-12);
  assertClose(isaTemperatureC(15000), -56.5, 1e-12);
  assertClose(pressureAtAltitudePa(0), 101325, 1e-12);
  assertClose(pressureAtAltitudePa(8000), 35600, 1e-12);
});

test("batch generator supports all 4 Mach profiles, presets, split f, custom offsets, and merge modes", () => {
  assert.equal(Object.keys(MACH_PROFILES).length, 4);
  assert.ok(HANDOFF_PRESETS.handoff_82);
  assert.ok(HANDOFF_PRESETS.high_altitude_cruise);
  assert.ok(HANDOFF_PRESETS.ground_extremes);
  assert.ok(HANDOFF_PRESETS.custom);

  const plus115 = generateHandoffScenarios({includeAirMinus115: true});
  assert.equal(plus115.length, 86);

  const highCruise = generateHandoffScenarios({preset: "high_altitude_cruise"});
  assert.equal(highCruise.length, 24);
  assert.ok(highCruise.every((r) => r.mode === "flight" && r.altitude_m >= 7000));

  const groundExtremes = generateHandoffScenarios({preset: "ground_extremes"});
  assert.equal(groundExtremes.length, 18);
  assert.ok(groundExtremes.every((r) => r.mode === "ground"));

  const case2 = generateHandoffScenarios({cabinPreset: "case2_21_27"});
  const cabinValues = new Set(case2.map((r) => r.cabin_c));
  assert.deepEqual([...cabinValues].sort((a, b) => a - b), [21, 27]);

  const splitRows = generateHandoffScenarios({
    preset: "custom",
    includeGround: false,
    airWeathers: ["ISA"],
    airAltitudes: [2000, 8000],
    recoveryFactorSplit: {
      enabled: true,
      thresholdM: 7620,
      belowMode: "handoff_poly",
      belowValue: 0.18,
      aboveMode: "fixed",
      aboveValue: 0.18,
    },
  });
  assert.equal(splitRows.length, 2);
  assert.equal(splitRows[0].recovery_factor_mode, "handoff_poly");
  assert.equal(splitRows[1].recovery_factor_mode, "fixed");
  assert.equal(splitRows[1].recovery_factor, 0.18);

  const customOffsetRows = generateHandoffScenarios({
    preset: "custom",
    includeGround: false,
    airWeathers: ["ISA+15"],
    airAltitudes: [8000],
    customIsaOffsets: [{label: "ISA+15", deltaC: 15, cold: false}],
  });
  assert.equal(customOffsetRows.length, 1);
  assert.equal(customOffsetRows[0].ambient_mode, "isa_offset");
  assert.equal(customOffsetRows[0].isa_delta_c, 15);

  const existing = [
    {id: highCruise[0].id, label: "kept", mode: "flight", altitude_m: 7000, ambient_c: 0, cabin_c: 24, mach: 0.7, cold: false},
  ];
  const appended = generateHandoffScenarios({
    preset: "high_altitude_cruise",
    mergeMode: "append",
    existingScenarios: existing,
  });
  assert.equal(appended.length, 24);
  assert.equal(appended[0].label, "kept");

  const summary = summarizeGeneratedScenarios(highCruise);
  assert.equal(summary.count, 24);
  assert.equal(summary.groundCount, 0);
  assert.equal(summary.airCount, 24);
  assert.ok(summary.minSkinC !== null && summary.maxSkinC !== null && summary.maxSkinC > summary.minSkinC);
});

test("new Track B files satisfy zero raw HTML controls, zero hardcoded hex, and clean CSS token usage", () => {
  const files = [
    "frontend/src/workbench/state/scenarioPhysics.js",
    "frontend/src/workbench/state/scenarioGenerator.js",
    "frontend/src/workbench/views/ScenarioWorkbench.jsx",
    "frontend/src/workbench/views/HandoffBatchGeneratorDialog.jsx",
    "frontend/src/workbench/views/scenario-workbench.css",
  ];
  const hexPattern = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  const rawControlPattern = /<(?:button|input|select|textarea|table)(?=[\s>/])/g;
  const customPropDeclPattern = /--(?:wb|ds)-[a-z0-9-]+\s*:/g;

  for (const rel of files) {
    const abs = resolve(repoRoot, rel);
    const raw = readFileSync(abs, "utf8");
    const isCss = rel.endsWith(".css");
    let stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    if (!isCss) stripped = stripped.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

    const hexes = stripped.match(hexPattern) ?? [];
    assert.deepEqual(hexes, [], `${rel} must contain zero hardcoded hex literals`);

    assert.equal(raw.includes("\u00b7"), false, `${rel} must not contain U+00B7 middle dot`);

    if (rel.endsWith(".jsx")) {
      const rawControls = stripped.match(rawControlPattern) ?? [];
      assert.deepEqual(rawControls, [], `${rel} must contain zero raw HTML controls`);
    }
    if (isCss) {
      const decls = stripped.match(customPropDeclPattern) ?? [];
      assert.deepEqual(decls, [], `${rel} must only consume var(--wb-*), never declare custom properties`);
    }
  }
});

test("P1-12: envelopeModel detects vNext field edits and scenarioCsv round-trips vNext & legacy columns", () => {
  const solved = {
    scenario_id: "sc-vnext",
    id: "sc-vnext",
    mode: "flight",
    weather: "ISA",
    altitude_m: 8000,
    ambient_mode: "isa_offset",
    isa_delta_c: 0,
    ambient_c: -37,
    cabin_c: 24,
    t_cabin_c: 24,
    speed_mode: "mach",
    speed_value: 0.78,
    mach: 0.78,
    recovery_factor_mode: "fixed",
    recovery_factor: 0.18,
    skin_mode: "recovery",
    t_skin_c: -13.3,
    solar_mode: "handoff",
    solar_irradiance_w_m2: 1200,
    cold: false,
    total_w: 5432,
  };

  // Every vNext field change must mark the row pending (stale) and clear solved total_w.
  const baseInput = {
    id: "sc-vnext",
    label: "巡航",
    mode: "flight",
    weather: "ISA",
    altitude_m: 8000,
    ambient_mode: "isa_offset",
    isa_delta_c: 0,
    ambient_c: -37,
    cabin_c: 24,
    speed_mode: "mach",
    speed_value: 0.78,
    mach: 0.78,
    recovery_factor_mode: "fixed",
    recovery_factor: 0.18,
    skin_mode: "recovery",
    solar_mode: "handoff",
    cold: false,
  };
  assert.equal(joinScenarios([baseInput], [solved])[0].pending, false);
  assert.equal(joinScenarios([baseInput], [solved])[0].total_w, 5432);

  for (const patch of [
    {ambient_mode: "specified"},
    {isa_delta_c: 15},
    {speed_mode: "tas_ms"},
    {speed_value: 250},
    {recovery_factor_mode: "handoff_poly"},
    {recovery_factor: 0.25},
    {skin_mode: "specified", skin_c: 10},
    {solar_mode: "specified"},
    {solar_irradiance_w_m2: 0},
    {cabin_temp_overrides_c: {zone1: 21}},
    {cold: true},
    {cabin_temp_c: 21},
  ]) {
    const joined = joinScenarios([{...baseInput, ...patch}], [solved])[0];
    assert.equal(joined.pending, true, `editing ${JSON.stringify(patch)} must mark scenario pending`);
    assert.equal(joined.total_w, undefined, `editing ${JSON.stringify(patch)} must drop stale total_w`);
  }

  // Extended vNext CSV round-trip preserves explicit 0 solar irradiance & cabin_temp_overrides_c.
  const vnextRows = [
    {
      id: "sc-1",
      label: "巡航零辐照",
      mode: "flight",
      weather: "ISA+15",
      altitude_m: 9000,
      ambient_c: -28.5,
      cabin_c: 24,
      mach: 0.79,
      cold: false,
      ambient_mode: "isa_offset",
      isa_delta_c: 15,
      speed_mode: "tas_kt",
      speed_value: 460,
      recovery_factor_mode: "fixed",
      recovery_factor: 0.18,
      skin_mode: "recovery",
      solar_mode: "specified",
      solar_irradiance_w_m2: 0,
      cabin_temp_overrides_c: {cockpit: 22, cabin: 25},
    },
  ];
  const csv = serializeScenarioCsv(vnextRows);
  assert.ok(csv.includes("ambient_mode,isa_delta_c,speed_mode,speed_value,recovery_factor_mode,recovery_factor,skin_mode,skin_c,solar_mode,solar_irradiance_w_m2,cabin_temp_overrides_json"));
  const parsed = parseScenarioCsv(csv);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], vnextRows[0]);
  assert.equal(parsed[0].solar_irradiance_w_m2, 0, "explicit 0 W/m2 must survive CSV round-trip");

  // Backward compatibility with legacy 9-column CSV.
  const legacyCsv = "\uFEFFid,label,mode,weather,altitude_m,ambient_c,cabin_c,mach,cold\r\nleg-1,地面 ISA | 0 m,ground,ISA,0,15,24,,false\r\n";
  const legacyParsed = parseScenarioCsv(legacyCsv);
  assert.deepEqual(legacyParsed, [
    {id: "leg-1", label: "地面 ISA | 0 m", mode: "ground", weather: "ISA", altitude_m: 0, ambient_c: 15, cabin_c: 24, mach: null, cold: false},
  ]);
});

test("P2-04: custom ISA offsets colliding with presets deduplicate IDs and CommitNumberInput preserves explicit 0", () => {
  const rows = generateHandoffScenarios({
    preset: "handoff_82",
    customIsaOffsets: [
      {label: "ISA", deltaC: 0, cold: false},
      {label: "ISA+25", deltaC: 25, cold: false},
      {label: "ISA+35", deltaC: 35, cold: false},
      {label: "ISA+12", deltaC: 12, cold: false},
    ],
  });
  const ids = rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, "all generated scenario IDs must be strictly unique");
  // Standard 82 + 1 new custom weather (ISA+12) * (6 ground + 13 air = 19) = 101 (ISA/ISA+25/ISA+35 deduplicated).
  assert.equal(rows.length, 101);

  // Verify ScenarioWorkbench CommitNumberInput does not swallow explicit 0 against empty string/null.
  const swSource = readFileSync(resolve(repoRoot, "frontend/src/workbench/views/ScenarioWorkbench.jsx"), "utf8");
  assert.ok(swSource.includes("const prevEmpty = value === null || value === undefined || value === \"\";"));
  assert.ok(swSource.includes("if (prevEmpty || num !== Number(value)) onCommit(num);"));
  assert.ok(swSource.includes("待重算"));
  assert.ok(swSource.includes("focusDiagnostic"));
});

test("R2-13/14/15: CSV round-trips Agent/TAS rows, zone_temperatures/wind/pressure, and ScenarioWorkbench exposes popover & zone focus hooks", () => {
  // R2-13: Agent-created ISA row (no weather, no ambient_c) + TAS-only flight row (no mach)
  const agentAndTasRows = [
    {
      id: "agent-cruise-11k",
      label: "11000m 巡航",
      mode: "flight",
      altitude_m: 11000,
      cabin_c: 24,
      cold: false,
      ambient_mode: "isa_offset",
      isa_delta_c: 0,
      speed_mode: "tas_kt",
      speed_value: 450,
      recovery_factor_mode: "fixed",
      recovery_factor: 0.18,
      zone_temperatures: {cockpit: 21.5, cabin: 24.5},
      ground_wind_speed_m_s: 2.2,
      cabin_pressure_pa: 81200,
      ambient_is_skin: false,
    },
  ];
  const csv = serializeScenarioCsv(agentAndTasRows);
  assert.ok(csv.includes("zone_temperatures_json"));
  assert.ok(csv.includes("ground_wind_speed_m_s"));
  assert.ok(csv.includes("cabin_pressure_pa"));
  assert.ok(csv.includes("ambient_is_skin"));
  const reparsed = parseScenarioCsv(csv);
  assert.equal(reparsed.length, 1);
  assert.equal(reparsed[0].weather, "ISA");
  assert.equal(reparsed[0].speed_mode, "tas_kt");
  assert.equal(reparsed[0].speed_value, 450);
  assert.equal(reparsed[0].mach, undefined);
  assert.deepEqual(reparsed[0].zone_temperatures, {cockpit: 21.5, cabin: 24.5});
  assert.equal(reparsed[0].ground_wind_speed_m_s, 2.2);
  assert.equal(reparsed[0].cabin_pressure_pa, 81200);
  assert.equal(reparsed[0].ambient_is_skin, false);

  // R2-15: AmbientEditorCell popover & nested zone_temperatures.<id> data-field attributes exist
  const swSource = readFileSync(resolve(repoRoot, "frontend/src/workbench/views/ScenarioWorkbench.jsx"), "utf8");
  assert.ok(swSource.includes('data-field="ambient_c"'));
  assert.ok(swSource.includes('data-field="isa_delta_c"'));
  assert.ok(swSource.includes('data-field="ambient_mode"'));
  assert.ok(swSource.includes("data-ambient-popover-for="));
  assert.ok(swSource.includes("data-field={`zone_temperatures.${zone.id}`}"));
});

test("Astra P2-1: ScenarioWorkbench resets detailTab and openAmbientRowId across row toggle, add, duplicate, delete, import, batch apply, and pack switch", () => {
  const swSource = readFileSync(resolve(repoRoot, "frontend/src/workbench/views/ScenarioWorkbench.jsx"), "utf8");

  // Extract each handler body and verify explicit drawer-tab + ambient-popover resets
  const expectResetInBlock = (marker, needTab = true, needAmbient = true) => {
    const start = swSource.indexOf(marker);
    assert.ok(start >= 0, `missing handler ${marker}`);
    const slice = swSource.slice(start, start + 900);
    if (needTab) assert.ok(slice.includes('setDetailTab("advanced")'), `${marker} must reset detailTab to "advanced"`);
    if (needAmbient) assert.ok(slice.includes("setOpenAmbientRowId(null)"), `${marker} must clear openAmbientRowId`);
  };

  expectResetInBlock("function addScenario()");
  expectResetInBlock("const duplicateScenario = useCallback");
  expectResetInBlock("const handleToggleExpand = useCallback");
  expectResetInBlock("async function handleImportCsv");
  expectResetInBlock("function handleBatchApply");
  expectResetInBlock("const handleSelectPack = useCallback");
  expectResetInBlock("if (prevPackIdRef.current !== scenarioSet?.id)");
  assert.ok(swSource.includes("onSwitch={handleSelectPack}"), "ScenarioPackPicker must route through handleSelectPack");
});

test("Astra R2 P2-02: cross-row diagnostic jump resets detailTab for ambient_c / mach while preserving ambient popover and zones tab", () => {
  const swSource = readFileSync(resolve(repoRoot, "frontend/src/workbench/views/ScenarioWorkbench.jsx"), "utf8");
  assert.ok(swSource.includes("export function resolveDiagnosticDrawerState("));
  assert.ok(swSource.includes("const nextDrawer = resolveDiagnosticDrawerState(rawField, targetScenario.id);"));
  assert.ok(swSource.includes("setDetailTab(nextDrawer.detailTab);"));
  assert.ok(swSource.includes("setOpenAmbientRowId(nextDrawer.openAmbientRowId);"));

  // Execute the pure resolver directly across cross-row diagnostic targets (ambient_c, mach, zone_temperatures, cabin_temp_overrides_c)
  const fnMatch = /export function resolveDiagnosticDrawerState\(([^)]*)\)\s*\{([\s\S]*?)\n\}/.exec(swSource);
  assert.ok(fnMatch, "resolveDiagnosticDrawerState body found");
  const resolveDiagnosticDrawerState = new Function(fnMatch[1], fnMatch[2]);

  assert.deepEqual(
    resolveDiagnosticDrawerState("ambient_c", "sc-row-b"),
    {field: "ambient_c", expandedId: "sc-row-b", detailTab: "advanced", openAmbientRowId: "sc-row-b"},
  );
  assert.deepEqual(
    resolveDiagnosticDrawerState("mach", "sc-row-b"),
    {field: "speed_value", expandedId: "sc-row-b", detailTab: "advanced", openAmbientRowId: null},
  );
  assert.deepEqual(
    resolveDiagnosticDrawerState("zone_temperatures.cockpit", "sc-row-b"),
    {field: "zone_temperatures.cockpit", expandedId: "sc-row-b", detailTab: "zones", openAmbientRowId: null},
  );
  assert.deepEqual(
    resolveDiagnosticDrawerState("cabin_temp_overrides_c.cabin", "sc-row-b"),
    {field: "zone_temperatures.cabin", expandedId: "sc-row-b", detailTab: "zones", openAmbientRowId: null},
  );
});

test("Track 2: ground->flight switch defaults f=0.18 while preserving existing flight rows and keeping f in advanced drawer", () => {
  const swSource = readFileSync(resolve(repoRoot, "frontend/src/workbench/views/ScenarioWorkbench.jsx"), "utf8");
  const fnMatch = /export function applyScenarioRowPatch\(([^)]*)\)\s*\{([\s\S]*?)\n\}/.exec(swSource);
  assert.ok(fnMatch, "applyScenarioRowPatch helper exported from ScenarioWorkbench.jsx");
  const applyScenarioRowPatch = new Function(
    "row",
    "patch",
    "DEFAULT_LUMPED_RECOVERY_F",
    fnMatch[2].replaceAll("defaultRecoveryF", "DEFAULT_LUMPED_RECOVERY_F"),
  );

  // 1. Switching ground -> flight without recovery_factor_mode defaults to fixed 0.18
  const groundRow = {
    id: "gnd-1",
    label: "地面高温",
    mode: "ground",
    weather: "ISA+25",
    altitude_m: 2000,
    ambient_c: 27,
    cabin_c: 24,
    mach: null,
    cold: false,
  };
  const switched = applyScenarioRowPatch(groundRow, {mode: "flight"}, DEFAULT_LUMPED_RECOVERY_F);
  assert.equal(switched.mode, "flight");
  assert.equal(switched.mach, 0.5);
  assert.equal(switched.recovery_factor_mode, "fixed");
  assert.equal(switched.recovery_factor, 0.18);
  const resolvedSwitched = resolveOperatingPoint(switched);
  assert.equal(resolvedSwitched.recovery_factor_source, "fixed");
  assertClose(resolvedSwitched.recovery_factor_effective, 0.18, 1e-15);

  // 2. Existing legacy flight row (without recovery_factor_mode) stays untouched when edited
  const legacyFlight = {
    id: "air-2k",
    label: "低空巡航",
    mode: "flight",
    weather: "ISA",
    altitude_m: 2000,
    ambient_c: 2,
    cabin_c: 24,
    mach: 0.5,
    cold: false,
  };
  const patchedLegacy = applyScenarioRowPatch(legacyFlight, {altitude_m: 2500}, DEFAULT_LUMPED_RECOVERY_F);
  assert.equal(patchedLegacy.recovery_factor_mode, undefined);
  assert.equal(patchedLegacy.recovery_factor, undefined);
  const resolvedLegacy = resolveOperatingPoint(patchedLegacy);
  assert.equal(resolvedLegacy.recovery_factor_source, "handoff_table");

  // 3. Explicit recovery_factor_mode on an existing flight row or ground row is preserved
  const explicitPoly = {...legacyFlight, recovery_factor_mode: "handoff_poly"};
  assert.equal(
    applyScenarioRowPatch(explicitPoly, {mach: 0.65}, DEFAULT_LUMPED_RECOVERY_F).recovery_factor_mode,
    "handoff_poly",
  );
  const groundWithExplicit = {...groundRow, recovery_factor_mode: "handoff_poly"};
  assert.equal(
    applyScenarioRowPatch(groundWithExplicit, {mode: "flight"}, DEFAULT_LUMPED_RECOVERY_F).recovery_factor_mode,
    "handoff_poly",
  );

  // 4. Recovery factor stays inside advanced drawer tab and NOT in main table header
  const advStart = swSource.indexOf('data-testid="scenario-detail-advanced"');
  const tableHeadStart = swSource.indexOf("<TableHeader>");
  const tableHeadEnd = swSource.indexOf("</TableHeader>");
  assert.ok(advStart > 0 && tableHeadStart > 0 && tableHeadEnd > tableHeadStart);
  assert.ok(swSource.slice(advStart, advStart + 3000).includes("气动恢复系数"));
  assert.equal(swSource.slice(tableHeadStart, tableHeadEnd).includes("气动恢复系数"), false);
});

test("Track 2: BlueprintViewport frame-range highlight and workflow onSelectPart maintain design-system purity", () => {
  const wfSource = readFileSync(resolve(repoRoot, "frontend/src/workflow.jsx"), "utf8");
  const bpvJsx = readFileSync(resolve(repoRoot, "frontend/src/domains/thermal_cabin/views/BlueprintViewport.jsx"), "utf8");
  const bpvCss = readFileSync(resolve(repoRoot, "frontend/src/domains/thermal_cabin/views/blueprint-viewport.css"), "utf8");

  assert.ok(wfSource.includes('part?.group === "frame_range"'));
  assert.ok(wfSource.includes("rangeStartId: part.rangeStartId"));
  assert.ok(wfSource.includes("rangeEndId: part.rangeEndId"));
  assert.ok(wfSource.includes("frameIds: part.frameIds"));

  assert.ok(bpvJsx.includes('data-testid="blueprint-frame-range-highlight"'));
  assert.ok(bpvJsx.includes('className="bpv-frame-range-band"'));
  assert.ok(bpvJsx.includes('className="bpv-frame-range-edge"'));
  assert.ok(bpvJsx.includes('is-in-range'));

  assert.ok(bpvCss.includes(".bpv-frame-range-band"));
  assert.ok(bpvCss.includes(".bpv-frame-range-edge"));
  assert.ok(bpvCss.includes(".bpv-frame-group.is-in-range .bpv-frame-line"));

  // Execute resolveActiveFrameRange directly across multi-frame, single-frame, frameIds-only, and non-range inputs
  const rangeFnMatch = /function resolveActiveFrameRange\(([^)]*)\)\s*\{([\s\S]*?)\n\}/.exec(bpvJsx);
  assert.ok(rangeFnMatch, "resolveActiveFrameRange helper present in BlueprintViewport.jsx");
  const resolveActiveFrameRange = new Function(rangeFnMatch[1], rangeFnMatch[2]);
  const sampleSide = {
    yTop: 96,
    yBot: 204,
    frames: [
      {id: "F10", label: "10", svgX: 200, yTop: 96, yBot: 204},
      {id: "F11", label: "11", svgX: 240, yTop: 96, yBot: 204},
      {id: "F12", label: "12", svgX: 280, yTop: 96, yBot: 204},
      {id: "F16", label: "16", svgX: 440, yTop: 96, yBot: 204},
    ],
  };

  const multiRange = resolveActiveFrameRange(sampleSide, {
    group: "frame_range",
    rangeStartId: "F11",
    rangeEndId: "F16",
    frameIds: ["F11", "F12", "F16"],
  });
  assert.ok(multiRange);
  assert.equal(multiRange.x0, 240);
  assert.equal(multiRange.x1, 440);
  assert.equal(multiRange.yTop, 96);
  assert.equal(multiRange.yBot, 204);
  assert.equal(multiRange.label, "第11-16框");
  assert.deepEqual([...multiRange.frameIdSet].sort(), ["F11", "F12", "F16"]);

  const singleRange = resolveActiveFrameRange(sampleSide, {
    group: "frame_range",
    rangeStartId: "F11",
    rangeEndId: "F11",
    frameIds: ["F11"],
  });
  assert.ok(singleRange);
  assert.equal(singleRange.x1 - singleRange.x0, 6);
  assert.equal(singleRange.x0, 237);
  assert.equal(singleRange.x1, 243);
  assert.equal(singleRange.label, "第11框");

  const idsOnlyRange = resolveActiveFrameRange(sampleSide, {
    group: "frame_range",
    frameIds: ["F12", "F10"],
  });
  assert.ok(idsOnlyRange);
  assert.equal(idsOnlyRange.x0, 200);
  assert.equal(idsOnlyRange.x1, 280);
  assert.equal(idsOnlyRange.label, "第10-12框");

  assert.equal(resolveActiveFrameRange(sampleSide, {group: "frames", id: "F11"}), null);
  assert.equal(resolveActiveFrameRange(sampleSide, null), null);

  const hexPattern = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  const rawControlPattern = /<(?:button|input|select|textarea|table)(?=[\s>/])/g;
  for (const [label, src, isCss] of [
    ["BlueprintViewport.jsx", bpvJsx, false],
    ["blueprint-viewport.css", bpvCss, true],
  ]) {
    let stripped = src.replace(/\/\*[\s\S]*?\*\//g, "");
    if (!isCss) stripped = stripped.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
    assert.deepEqual(stripped.match(hexPattern) ?? [], [], `${label} must have 0 hardcoded hex literals`);
    assert.equal(src.includes("\u00b7"), false, `${label} must not contain U+00B7 middle dot`);
    if (!isCss) {
      assert.deepEqual(stripped.match(rawControlPattern) ?? [], [], `${label} must have 0 raw HTML controls`);
    }
  }
});
