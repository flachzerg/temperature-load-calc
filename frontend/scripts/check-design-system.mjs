/**
 * Static design-system ratchet gate for Bauhaus Workbench vNext (zero external dependencies).
 *
 * Verifies:
 *   1. Built-in theme JSON schema completeness, anti-CSS-injection safety, Bauhaus defaults, and WCAG 2.1 AA >= 4.5:1.
 *   2. Five-layer component registry integrity and index.js re-export completeness.
 *   3. Zero hardcoded hex colors & zero fixed Tailwind palette classes in frontend/src/components/ui/*.tsx.
 *   4. Zero hardcoded hex colors in migrated design-system & core CSS files and zero cross-file duplicate --wb-* declarations.
 *   5. Ratchet ceilings (only allowed to decrease, never increase) on remaining legacy raw HTML controls and CSS hex colors.
 */

import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {dirname, join, relative, resolve} from "node:path";
import {fileURLToPath} from "node:url";

import {auditThemeContrast} from "../src/design-system/themes/contrast.js";
import {
  BUILTIN_THEMES,
  REQUIRED_COLOR_KEYS,
  REQUIRED_GEOMETRY_KEYS,
  validateThemeManifest,
} from "../src/design-system/themes/engine.js";
import {LAYER_IDS, validateRegistryEntry} from "../src/design-system/contracts.js";
import {COMPONENT_REGISTRY, getRegistrySummary} from "../src/design-system/registry.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(scriptDir, "..");
const repoRoot = resolve(frontendRoot, "..");
const srcRoot = resolve(frontendRoot, "src");

/**
 * Recorded Wave 3-A2 ratchet baselines (strictly monotonic: counts may only decrease in subsequent waves).
 */
const RATCHET_BASELINE = Object.freeze({
  rawHtmlControlsTotal: 0,
  rawHtmlControlsByFile: Object.freeze({}),
  cssHexTotal: 0,
  cssHexByFile: Object.freeze({}),
});

/** Files required to maintain strictly zero hardcoded hex literals. */
const ZERO_HEX_FILES = Object.freeze([
  "styles.css",
  "workflow/select.css",
  "workflow/tabs-bar.css",
  "workbench/ui/AppTooltip.jsx",
  "design-system/components/FlatNumeric.jsx",
  "design-system/components/SegmentedControl.jsx",
  "design-system/components/ThemeSwitcher.jsx",
  "workflow/Canvas.jsx",
  "workflow/Envelope3D.jsx",
  "workflow/HeatBreakdown.jsx",
  "domains/thermal_cabin/layers/StackSection.jsx",
  "domains/thermal_cabin/production/ThermalProductionLines.jsx",
  "domains/thermal_cabin/views/physics-options.css",
  "workflow/canvas.css",
  "workflow/strategy/strategy.css",
  "domains/thermal_cabin/thermal-domain.css",
  "workflow/panels.css",
  "workbench/workbench.css",
  "workbench/production/tno-rail.css",
  "workflow/modular-pipeline.css",
  "workflow/heat-breakdown.css",
  "workflow/parameter-panel.css",
  "workflow/envelope.css",
  "workflow/table-sort.css",
  "workflow/delivery.css",
  "workflow/blueprint.css",
  "workflow/aircraft-blueprint.css",
  "domains/thermal_cabin/blueprint/aeroBlueprint.css",
]);

const HEX_PATTERN = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const FIXED_TAILWIND_COLOR_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950))(?:\/[0-9]{1,3})?\b/g;
const RAW_HTML_CONTROL_PATTERN = /<(?:button|input|select|textarea|table)(?=[\s>/])/g;

/** Recursively list all files under a directory. */
function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

/** Strip block and single-line comments before scanning JSX/TSX/CSS. */
function stripComments(source, isCss = false) {
  let text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  if (!isCss) {
    text = text.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
  }
  return text;
}

const failures = [];
const infoLines = [];

// 1. Built-in theme JSON completeness & WCAG 2.1 AA (>= 4.5:1)
for (const preset of BUILTIN_THEMES) {
  try {
    const validated = validateThemeManifest(preset, {checkContrast: false});
    if (Object.keys(validated.colors).length !== REQUIRED_COLOR_KEYS.length) {
      failures.push(`Theme "${preset.id}" color key count mismatch`);
    }
    if (Object.keys(validated.geometry).length !== REQUIRED_GEOMETRY_KEYS.length) {
      failures.push(`Theme "${preset.id}" geometry key count mismatch`);
    }
    const audit = auditThemeContrast(validated, 4.5);
    if (!audit.ok) {
      for (const item of audit.failures) {
        failures.push(
          `Theme "${preset.id}" failed WCAG AA (${item.ratio}:1 < 4.5:1): ${item.fg} (${item.fgValue}) on ${item.bg} (${item.bgValue})`,
        );
      }
    } else {
      infoLines.push(`  theme ${preset.id}: schema OK, WCAG AA OK (worst ${audit.worstRatio}:1 >= 4.5:1)`);
    }
  } catch (cause) {
    failures.push(`Theme "${preset.id}" validation error: ${cause.message}`);
  }
}

const bauhausLight = BUILTIN_THEMES.find((item) => item.id === "bauhaus-light");
if (!bauhausLight) {
  failures.push("Missing default preset bauhaus-light");
} else {
  if (bauhausLight.geometry.radiusPane !== "0px" || bauhausLight.geometry.radiusCard !== "0px") {
    failures.push("bauhaus-light must enforce 0px pane/card radius");
  }
  if (bauhausLight.geometry.shadowPane !== "none" || bauhausLight.geometry.shadowCard !== "none") {
    failures.push("bauhaus-light must enforce zero pane/card shadow");
  }
  if (bauhausLight.geometry.gradientHeader !== "none") {
    failures.push("bauhaus-light must enforce gradientHeader: none");
  }
}

// 2. Inline zero-FOUC boot script check
const indexHtmlPath = resolve(frontendRoot, "index.html");
const indexHtml = readFileSync(indexHtmlPath, "utf8");
const inlineScriptMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
if (!inlineScriptMatch) {
  failures.push("frontend/index.html is missing inline zero-FOUC theme boot script");
} else {
  const bytes = Buffer.byteLength(inlineScriptMatch[1], "utf8");
  if (bytes >= 512) {
    failures.push(`frontend/index.html inline FOUC script too large: ${bytes} bytes (limit < 512)`);
  } else {
    infoLines.push(`  zero-FOUC boot script: ${bytes} bytes (< 512 B)`);
  }
}

// 3. Five-layer component registry integrity & index.js export coverage
const summary = getRegistrySummary();
const uiFiles = walkFiles(resolve(srcRoot, "components/ui")).filter((file) => file.endsWith(".tsx"));
const registeredSources = new Set(COMPONENT_REGISTRY.map((entry) => entry.source));
const indexJsSource = readFileSync(resolve(srcRoot, "design-system/index.js"), "utf8");

if (summary.byLayer.L1 !== uiFiles.length) {
  failures.push(`Registry L1 count (${summary.byLayer.L1}) does not match components/ui/*.tsx count (${uiFiles.length})`);
}

for (const layer of LAYER_IDS) {
  if (!(summary.byLayer[layer] > 0)) {
    failures.push(`Registry layer ${layer} must be non-empty (got ${summary.byLayer[layer] ?? 0})`);
  }
}

for (const entry of COMPONENT_REGISTRY) {
  const valid = validateRegistryEntry(entry);
  if (!valid.ok) {
    failures.push(`Invalid registry entry ${entry.id}: ${valid.errors.join("; ")}`);
  }
  const absPath = resolve(repoRoot, entry.source);
  if (!existsSync(absPath)) {
    failures.push(`Registered component source missing: ${entry.source}`);
    continue;
  }
  const sourceCode = readFileSync(absPath, "utf8");
  for (const symbol of entry.exports) {
    const symbolInSource = new RegExp(`\\b${symbol}\\b`);
    if (!symbolInSource.test(sourceCode)) {
      failures.push(`Component symbol "${symbol}" (${entry.id}) not found in ${entry.source}`);
    }
    if (entry.layer === "L1" || entry.layer === "L2") {
      const exportPattern = new RegExp(`\\b${symbol}\\b`);
      if (!exportPattern.test(indexJsSource)) {
        failures.push(`Component symbol "${symbol}" (${entry.id}) is not re-exported by design-system/index.js`);
      }
    }
  }
}

for (const uiFile of uiFiles) {
  const repoRel = relative(repoRoot, uiFile).replaceAll("\\", "/");
  if (!registeredSources.has(repoRel)) {
    failures.push(`Unregistered UI primitive on disk: ${repoRel}`);
  }
}
infoLines.push(
  `  component registry: ${summary.total} entries (${LAYER_IDS.map((l) => `${l}=${summary.byLayer[l]}`).join(", ")})`,
);

// 4. L1 UI primitive purity (zero hex, zero fixed Tailwind palette colors, required data-slot, zero U+00B7)
let uiHexTotal = 0;
let uiFixedPaletteTotal = 0;
for (const uiFile of uiFiles) {
  const rel = relative(srcRoot, uiFile).replaceAll("\\", "/");
  const raw = readFileSync(uiFile, "utf8");
  const stripped = stripComments(raw, false);

  if (raw.includes("\u00b7")) {
    failures.push(`Forbidden U+00B7 middle dot found in ${rel}`);
  }
  if (!raw.includes("data-slot=")) {
    failures.push(`Missing data-slot attribute in L1 primitive ${rel}`);
  }
  const hexes = stripped.match(HEX_PATTERN) ?? [];
  if (hexes.length > 0) {
    uiHexTotal += hexes.length;
    failures.push(`Hardcoded hex in L1 primitive ${rel}: ${hexes.join(", ")}`);
  }
  const fixedColors = stripped.match(FIXED_TAILWIND_COLOR_PATTERN) ?? [];
  if (fixedColors.length > 0) {
    uiFixedPaletteTotal += fixedColors.length;
    failures.push(`Fixed Tailwind palette class in L1 primitive ${rel}: ${fixedColors.join(", ")}`);
  }
}
infoLines.push(`  L1 primitives (${uiFiles.length} files): hex=${uiHexTotal}, fixed-palette=${uiFixedPaletteTotal}`);

// 5. Migrated files zero-hex & design-system components zero raw HTML controls
for (const rel of ZERO_HEX_FILES) {
  const full = resolve(srcRoot, rel);
  if (!existsSync(full)) {
    failures.push(`Expected migrated file missing: ${rel}`);
    continue;
  }
  const raw = readFileSync(full, "utf8");
  const stripped = stripComments(raw, rel.endsWith(".css"));
  const hexes = stripped.match(HEX_PATTERN) ?? [];
  if (hexes.length > 0) {
    failures.push(`Hardcoded hex found in migrated file ${rel}: ${hexes.join(", ")}`);
  }
  if (rel.startsWith("design-system/components/")) {
    const rawControls = stripped.match(RAW_HTML_CONTROL_PATTERN) ?? [];
    if (rawControls.length > 0) {
      failures.push(`Raw HTML control bypass in design-system component ${rel}: ${rawControls.join(", ")}`);
    }
  }
}

// 6. Cross-file duplicate --wb-* and --ds-* CSS custom property declarations
const allSrcFiles = walkFiles(srcRoot);
const wbDeclFiles = new Map();
const dsDeclFiles = new Map();

for (const file of allSrcFiles) {
  if (!file.endsWith(".css")) continue;
  const rel = relative(srcRoot, file).replaceAll("\\", "/");
  const stripped = stripComments(readFileSync(file, "utf8"), true);
  for (const match of stripped.matchAll(/(--(?:wb|ds)-[a-z0-9-]+)\s*:/g)) {
    const prop = match[1];
    const bucket = prop.startsWith("--wb-") ? wbDeclFiles : dsDeclFiles;
    if (!bucket.has(prop)) bucket.set(prop, new Set());
    bucket.get(prop).add(rel);
  }
}

for (const [prop, files] of wbDeclFiles.entries()) {
  if (files.size > 1) {
    failures.push(`Duplicate --wb-* CSS variable "${prop}" declared across multiple files: ${[...files].join(", ")}`);
  }
}
for (const [prop, files] of dsDeclFiles.entries()) {
  if (files.size > 1) {
    failures.push(`Duplicate --ds-* CSS variable "${prop}" declared across multiple files: ${[...files].join(", ")}`);
  }
}
infoLines.push(`  CSS custom properties: ${wbDeclFiles.size} unique --wb-*, ${dsDeclFiles.size} unique --ds-* (0 cross-file duplicates)`);

// 7. Ratchet baselines: legacy raw HTML controls & legacy CSS hardcoded hex colors (monotonic non-increasing)
let actualRawTotal = 0;
const actualRawByFile = {};
for (const file of allSrcFiles) {
  if (!/\.(jsx|tsx)$/.test(file)) continue;
  const rel = relative(srcRoot, file).replaceAll("\\", "/");
  if (rel.startsWith("components/ui/")) continue;
  const stripped = stripComments(readFileSync(file, "utf8"), false);
  const matches = stripped.match(RAW_HTML_CONTROL_PATTERN) ?? [];
  if (matches.length > 0) {
    actualRawByFile[rel] = matches.length;
    actualRawTotal += matches.length;
  }
}

if (actualRawTotal > RATCHET_BASELINE.rawHtmlControlsTotal) {
  failures.push(
    `Raw HTML control ratchet exceeded: ${actualRawTotal} > baseline ${RATCHET_BASELINE.rawHtmlControlsTotal}`,
  );
}
for (const [rel, count] of Object.entries(actualRawByFile)) {
  const ceiling = RATCHET_BASELINE.rawHtmlControlsByFile[rel] ?? 0;
  if (count > ceiling) {
    failures.push(`Raw HTML control regression in ${rel}: ${count} > baseline ${ceiling}`);
  }
}

let actualHexTotal = 0;
const actualHexByFile = {};
for (const file of allSrcFiles) {
  if (!file.endsWith(".css")) continue;
  const rel = relative(srcRoot, file).replaceAll("\\", "/");
  if (rel.startsWith("design-system/tokens/")) continue;
  const stripped = stripComments(readFileSync(file, "utf8"), true);
  const matches = stripped.match(HEX_PATTERN) ?? [];
  if (matches.length > 0) {
    actualHexByFile[rel] = matches.length;
    actualHexTotal += matches.length;
  }
}

if (actualHexTotal > RATCHET_BASELINE.cssHexTotal) {
  failures.push(`CSS hex ratchet exceeded: ${actualHexTotal} > baseline ${RATCHET_BASELINE.cssHexTotal}`);
}
for (const [rel, count] of Object.entries(actualHexByFile)) {
  const ceiling = RATCHET_BASELINE.cssHexByFile[rel] ?? 0;
  if (count > ceiling) {
    failures.push(`CSS hex regression in ${rel}: ${count} > baseline ${ceiling}`);
  }
}

infoLines.push(
  `  ratchet raw HTML controls: ${actualRawTotal} / ${RATCHET_BASELINE.rawHtmlControlsTotal} across ${Object.keys(actualRawByFile).length} legacy files`,
);
infoLines.push(
  `  ratchet legacy CSS hex: ${actualHexTotal} / ${RATCHET_BASELINE.cssHexTotal} across ${Object.keys(actualHexByFile).length} legacy files`,
);

if (failures.length > 0) {
  console.error("Design-system gate FAILED:");
  for (const line of failures) console.error("  [FAIL] " + line);
  process.exit(1);
}

console.log("Design-system gate PASSED:");
for (const line of infoLines) console.log(line);
