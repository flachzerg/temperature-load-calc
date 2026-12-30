/** Unit tests for the Bauhaus Workbench ThemeEngine, WCAG contrast checker, registry, and zero-FOUC boot script. */

import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import vm from "node:vm";

import {
  BUILTIN_THEMES,
  BUILTIN_THEME_IDS,
  DEFAULT_THEME_ID,
  REQUIRED_COLOR_KEYS,
  REQUIRED_GEOMETRY_KEYS,
  STORAGE_KEYS,
  STYLE_ELEMENT_ID,
  ThemeEngine,
  isSafeCssColor,
  isSafeGeometryValue,
  tokenKeyToCssVar,
  validateThemeManifest,
} from "./themes/engine.js";
import {auditThemeContrast, contrastRatio, pickAccessibleInk} from "./themes/contrast.js";
import {COMPONENT_LAYERS, validateRegistryEntry} from "./contracts.js";
import {COMPONENT_REGISTRY, getComponentMeta, getRegistrySummary, listComponentsByLayer} from "./registry.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../../..");

/** Create a minimal mock Document and Storage for testing DOM :root injection without jsdom. */
function createMockEnv(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const storageRef = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };

  const styleMap = new Map();
  const rootStyleProps = new Map([
    ["background", "#ffffff"],
    ["color", "#0f172a"],
  ]);
  const rootStyle = {
    colorScheme: "",
    set background(v) {
      rootStyleProps.set("background", v);
    },
    get background() {
      return rootStyleProps.get("background") ?? "";
    },
    set color(v) {
      rootStyleProps.set("color", v);
    },
    get color() {
      return rootStyleProps.get("color") ?? "";
    },
    removeProperty(prop) {
      rootStyleProps.delete(prop);
    },
  };
  const metaAttrs = new Map([["content", "light"]]);
  const metaEl = {
    setAttribute(name, value) {
      metaAttrs.set(name, value);
    },
    getAttribute(name) {
      return metaAttrs.get(name) ?? null;
    },
  };

  const headChildren = [];
  const documentRef = {
    documentElement: {
      dataset: {},
      style: rootStyle,
    },
    head: {
      appendChild(node) {
        headChildren.push(node);
        if (node.id) styleMap.set(node.id, node);
        return node;
      },
      children: headChildren,
    },
    createElement(tag) {
      return {tagName: tag.toUpperCase(), id: "", textContent: ""};
    },
    getElementById(id) {
      return styleMap.get(id) ?? null;
    },
    querySelector(selector) {
      return selector === 'meta[name="color-scheme"]' ? metaEl : null;
    },
  };

  return {documentRef, storageRef, store, rootStyleProps, metaEl};
}

test("all three built-in themes pass schema validation and WCAG 2.1 AA >= 4.5:1", () => {
  assert.equal(BUILTIN_THEMES.length, 3);
  const ids = BUILTIN_THEMES.map((item) => item.id);
  assert.deepEqual(ids, ["bauhaus-light", "teal-precision", "bauhaus-dark"]);

  for (const preset of BUILTIN_THEMES) {
    const validated = validateThemeManifest(preset);
    assert.equal(validated.id, preset.id);
    assert.equal(Object.keys(validated.colors).length, REQUIRED_COLOR_KEYS.length);
    assert.equal(Object.keys(validated.geometry).length, REQUIRED_GEOMETRY_KEYS.length);
    const audit = auditThemeContrast(validated, 4.5);
    assert.equal(audit.ok, true, `${preset.id} contrast failures: ${JSON.stringify(audit.failures)}`);
    assert.ok(audit.worstRatio >= 4.5, `${preset.id} worst contrast ${audit.worstRatio}`);
  }
});

test("bauhaus-light enforces Bauhaus flat design tokens and compact engineering density", () => {
  const light = BUILTIN_THEMES.find((item) => item.id === "bauhaus-light");
  assert.ok(light);
  assert.equal(light.type, "light");
  assert.equal(light.density, "compact");
  assert.equal(light.colors["wb.bg.surface"], "#ffffff");
  assert.equal(light.colors["wb.bg.subtle"], "#fafafa");
  assert.equal(light.colors["wb.border.hairline"], "#e5e7eb");
  assert.equal(light.colors["wb.brand.primary"], "#0f172a");
  assert.equal(light.colors["wb.brand.primaryFg"], "#ffffff");
  assert.equal(light.geometry.radiusPane, "0px");
  assert.equal(light.geometry.radiusCard, "0px");
  assert.equal(light.geometry.radiusControl, "3px");
  assert.equal(light.geometry.radiusPopover, "4px");
  assert.equal(light.geometry.radiusComposer, "8px");
  assert.equal(light.geometry.shadowPane, "none");
  assert.equal(light.geometry.shadowCard, "none");
  assert.equal(light.geometry.shadowControl, "none");
  assert.equal(light.geometry.gradientHeader, "none");
  assert.equal(light.geometry.controlInputHeight, "26px");
  assert.equal(light.geometry.controlButtonHeight, "28px");
  assert.equal(light.geometry.tableHeadHeight, "30px");
});

test("ThemeEngine initializes bauhaus-light, switches themes live, updates :root style, and notifies subscribers", () => {
  const env = createMockEnv();
  const engine = new ThemeEngine({documentRef: env.documentRef, storageRef: env.storageRef});

  const initial = engine.getActiveTheme();
  assert.equal(initial.id, DEFAULT_THEME_ID);
  assert.equal(initial.type, "light");
  assert.equal(initial.density, "compact");
  assert.equal(env.documentRef.documentElement.dataset.theme, "bauhaus-light");
  assert.equal(env.documentRef.documentElement.dataset.uiTheme, "light");
  assert.equal(env.documentRef.documentElement.dataset.density, "compact");
  assert.equal(env.documentRef.documentElement.style.colorScheme, "light");
  assert.equal(env.rootStyleProps.has("background"), false, "boot inline background cleared on mount");

  const styleEl = env.documentRef.getElementById(STYLE_ELEMENT_ID);
  assert.ok(styleEl, "<style id='wb-active-theme'> created in head");
  assert.match(styleEl.textContent, /--wb-bg-surface:\s*#ffffff;/);
  assert.match(styleEl.textContent, /--wb-radius-pane:\s*0px;/);

  const events = [];
  const unsubscribe = engine.subscribe((snap) => events.push(snap.id));

  const dark = engine.applyTheme("bauhaus-dark");
  assert.equal(dark.id, "bauhaus-dark");
  assert.equal(dark.isDark, true);
  assert.equal(env.documentRef.documentElement.dataset.theme, "bauhaus-dark");
  assert.equal(env.documentRef.documentElement.dataset.uiTheme, "dark");
  assert.equal(env.metaEl.getAttribute("content"), "dark");
  assert.equal(env.storageRef.getItem(STORAGE_KEYS.themeId), "bauhaus-dark");
  assert.match(styleEl.textContent, /--wb-bg-canvas:\s*#080c13;/);

  const teal = engine.applyTheme("teal-precision", {colors: {"wb.brand.primary": "#115e59"}, density: "compact"});
  assert.equal(teal.id, "teal-precision");
  assert.equal(teal.density, "compact");
  assert.equal(teal.colors["wb.brand.primary"], "#115e59");
  assert.equal(teal.tokens.brand.primary, "#115e59");
  assert.match(styleEl.textContent, /--wb-brand-primary:\s*#115e59;/);
  assert.match(styleEl.textContent, /--wb-control-input-height:\s*26px;/);

  engine.setDensity("default");
  assert.equal(engine.getActiveTheme().density, "default");
  assert.equal(env.documentRef.documentElement.dataset.density, "default");
  assert.match(styleEl.textContent, /--wb-control-input-height:\s*32px;/);

  assert.deepEqual(events, ["bauhaus-dark", "teal-precision", "teal-precision"]);
  unsubscribe();

  engine.resetTheme();
  assert.equal(engine.getActiveTheme().id, "bauhaus-light");
  assert.equal(engine.getActiveTheme().density, "compact");
  assert.deepEqual(events, ["bauhaus-dark", "teal-precision", "teal-precision"]);
});

test("ThemeEngine export/import round-trips custom themes and persists across reloads", () => {
  const env = createMockEnv();
  const engine = new ThemeEngine({documentRef: env.documentRef, storageRef: env.storageRef});

  const exported = JSON.parse(engine.exportThemeJson("bauhaus-light"));
  exported.id = "custom-drafting";
  exported.name = "Custom Drafting";
  exported.label = "工程制图自定义";
  exported.colors["wb.brand.primary"] = "#1e3a8a";
  exported.colors["wb.brand.primaryHover"] = "#1e40af";

  const active = engine.importThemeJson(JSON.stringify(exported));
  assert.equal(active.id, "custom-drafting");
  assert.equal(active.colors["wb.brand.primary"], "#1e3a8a");
  assert.ok(engine.listThemes().some((item) => item.id === "custom-drafting"));

  // Simulate full browser reload with the same localStorage
  const reloaded = new ThemeEngine({documentRef: createMockEnv().documentRef, storageRef: env.storageRef});
  assert.equal(reloaded.getActiveTheme().id, "custom-drafting");
  assert.equal(reloaded.getActiveTheme().colors["wb.brand.primary"], "#1e3a8a");
});

test("ThemeEngine blocks CSS injection, XSS payloads, prototype pollution, and low-contrast themes", () => {
  const engine = new ThemeEngine({documentRef: null, storageRef: null});
  const base = JSON.parse(engine.exportThemeJson("bauhaus-light"));

  const maliciousColors = [
    "#ffffff; } body { background: red",
    "#ffffff </style><script>alert(1)</script>",
    "url(javascript:alert(1))",
    "expression(alert(1))",
    "@import url(https://evil.example/a.css)",
    "rgb(0,0,0); color: red",
    "red\nbackground: url(x)",
  ];
  for (const payload of maliciousColors) {
    assert.equal(isSafeCssColor(payload), false, `expected reject color: ${payload}`);
    const bad = structuredClone(base);
    bad.id = "xss-theme";
    bad.colors["wb.bg.surface"] = payload;
    assert.throws(() => engine.importThemeJson(JSON.stringify(bad)), /非法|缺失/);
    assert.throws(() => engine.applyTheme("bauhaus-light", {colors: {"wb.bg.surface": payload}}), /非法/);
  }

  const maliciousGeometries = [
    ["radiusPane", "0px; background: url(evil)"],
    ["shadowPopover", "0 2px 4px rgba(0,0,0,0.1); } *{display:none}"],
    ["gradientHeader", "url(https://evil.example/bg.png)"],
    ["borderPane", "1px solid red; @import 'x'"],
  ];
  for (const [key, payload] of maliciousGeometries) {
    assert.equal(isSafeGeometryValue(key, payload), false, `expected reject geometry ${key}: ${payload}`);
    const bad = structuredClone(base);
    bad.id = "xss-geom";
    bad.geometry[key] = payload;
    assert.throws(() => engine.importThemeJson(JSON.stringify(bad)), /非法|缺失/);
  }

  // Prototype pollution and malformed IDs
  assert.throws(() => engine.importThemeJson('{"schemaVersion":1,"id":"__proto__"}'), /非法/);
  assert.throws(() => engine.importThemeJson('{"schemaVersion":1,"id":"bad/id<script>"}'), /非法/);
  assert.throws(() => engine.importThemeJson("not valid json"), /解析失败/);

  // Low contrast theme rejected by WCAG AA gate
  const lowContrast = structuredClone(base);
  lowContrast.id = "low-contrast";
  lowContrast.colors["wb.ink.primary"] = "#cccccc";
  assert.throws(() => engine.importThemeJson(JSON.stringify(lowContrast)), /WCAG AA/);
});

test("tokenKeyToCssVar and WCAG contrast helpers produce accurate values", () => {
  assert.equal(tokenKeyToCssVar("wb.bg.activeRow"), "--wb-bg-active-row");
  assert.equal(tokenKeyToCssVar("wb.tooltip.kbdBg"), "--wb-tooltip-kbd-bg");
  assert.equal(tokenKeyToCssVar("radiusPane"), "--wb-radius-pane");
  assert.equal(tokenKeyToCssVar("controlInputHeight"), "--wb-control-input-height");

  assert.equal(Number(contrastRatio("#000000", "#ffffff").toFixed(2)), 21);
  assert.equal(Number(contrastRatio("#ffffff", "#ffffff").toFixed(2)), 1);
  assert.equal(pickAccessibleInk("#ffffff"), "#0f172a");
  assert.equal(pickAccessibleInk("#0f172a"), "#ffffff");
});

test("ThemeEngine rejects built-in theme ID collisions on importThemeJson and registerTheme", () => {
  const env = createMockEnv();
  const engine = new ThemeEngine({documentRef: env.documentRef, storageRef: env.storageRef});
  assert.deepEqual([...BUILTIN_THEME_IDS], ["bauhaus-light", "teal-precision", "bauhaus-dark"]);

  for (const builtinId of BUILTIN_THEME_IDS) {
    const original = engine.getTheme(builtinId);
    const spoofed = JSON.parse(engine.exportThemeJson(builtinId));
    spoofed.name = "Hijacked Theme";
    spoofed.label = "恶意覆写主题";

    assert.throws(() => engine.importThemeJson(JSON.stringify(spoofed)), /保留|内置/);
    assert.throws(() => engine.registerTheme(spoofed), /保留|内置/);

    const after = engine.getTheme(builtinId);
    assert.equal(after.name, original.name, `built-in theme ${builtinId} must remain unmodified in memory`);
    assert.equal(after.label, original.label);
    assert.equal(after.colors["wb.brand.primary"], original.colors["wb.brand.primary"]);
  }
  assert.equal(engine.getActiveTheme().id, DEFAULT_THEME_ID);
});

test("five-layer registry covers all L1-L5 layers with non-empty verified components", () => {
  const summary = getRegistrySummary();
  assert.equal(summary.byLayer.L1, 19);
  assert.equal(summary.byLayer.L2, 6);
  assert.equal(summary.byLayer.L3, 2);
  assert.equal(summary.byLayer.L4, 5);
  assert.equal(summary.byLayer.L5, 3);
  assert.equal(summary.total, 35);
  assert.deepEqual(Object.keys(COMPONENT_LAYERS), ["L1", "L2", "L3", "L4", "L5"]);
  for (const layer of Object.keys(COMPONENT_LAYERS)) {
    assert.ok(summary.byLayer[layer] > 0, `layer ${layer} must be non-empty`);
  }

  const seenIds = new Set();
  for (const entry of COMPONENT_REGISTRY) {
    const check = validateRegistryEntry(entry);
    assert.equal(check.ok, true, `${entry.id}: ${check.errors.join("; ")}`);
    assert.equal(seenIds.has(entry.id), false, `duplicate component id ${entry.id}`);
    seenIds.add(entry.id);
    assert.equal(existsSync(resolve(repoRoot, entry.source)), true, `missing source file ${entry.source}`);
  }
  assert.ok(getComponentMeta("textarea"), "Textarea registered as L1 primitive");
  assert.ok(getComponentMeta("theme-switcher"), "ThemeSwitcher registered as L2 control");
  assert.ok(getComponentMeta("horizontal-splitter"), "HorizontalSplitter registered as L3 layout");
  assert.ok(getComponentMeta("resizable-workbench-pane"), "ResizableWorkbenchPane registered as L3 layout");
  assert.ok(getComponentMeta("blueprint-viewport"), "BlueprintViewport registered as L4 diagnostic");
  assert.ok(getComponentMeta("aircraft-design-dock"), "AircraftDesignDock registered as L4 diagnostic");
  assert.ok(getComponentMeta("scenario-workbench"), "ScenarioWorkbench registered as L4 diagnostic");
  assert.ok(getComponentMeta("envelope-3d"), "Envelope3D registered as L4 diagnostic");
  assert.ok(getComponentMeta("formula"), "Formula registered as L4 diagnostic");
  assert.ok(getComponentMeta("agent-dock"), "AgentDock registered as L5 agent primitive");
  assert.ok(getComponentMeta("change-plan-card"), "ChangePlanCard registered as L5 agent primitive");
  assert.ok(getComponentMeta("agent-composer"), "AgentComposer registered as L5 agent primitive");
  assert.equal(listComponentsByLayer("L1").length, 19);
  assert.equal(listComponentsByLayer("L2").length, 6);
  assert.equal(listComponentsByLayer("L3").length, 2);
  assert.equal(listComponentsByLayer("L4").length, 5);
  assert.equal(listComponentsByLayer("L5").length, 3);
});

test("index.html inline zero-FOUC boot script is < 0.5 KB and initializes bauhaus-light before mount", () => {
  const html = readFileSync(resolve(repoRoot, "frontend/index.html"), "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "inline zero-FOUC script must exist in frontend/index.html");
  const scriptBody = match[1];
  const byteLength = Buffer.byteLength(scriptBody, "utf8");
  assert.ok(byteLength < 512, `inline FOUC script must be < 512 bytes (got ${byteLength})`);

  // Execute with empty localStorage -> defaults to bauhaus-light
  const emptyDoc = {documentElement: {dataset: {}, style: {}}};
  vm.runInNewContext(scriptBody, {
    document: emptyDoc,
    localStorage: {getItem: () => null},
  });
  assert.equal(emptyDoc.documentElement.dataset.theme, "bauhaus-light");
  assert.equal(emptyDoc.documentElement.dataset.uiTheme, "light");
  assert.equal(emptyDoc.documentElement.dataset.density, "compact");
  assert.equal(emptyDoc.documentElement.style.colorScheme, "light");

  // Execute with stored bauhaus-dark -> activates dark immediately before mount
  const darkDoc = {documentElement: {dataset: {}, style: {}}};
  vm.runInNewContext(scriptBody, {
    document: darkDoc,
    localStorage: {getItem: (k) => (k === "wb.theme" ? "bauhaus-dark" : k === "wb.density" ? "default" : null)},
  });
  assert.equal(darkDoc.documentElement.dataset.theme, "bauhaus-dark");
  assert.equal(darkDoc.documentElement.dataset.uiTheme, "dark");
  assert.equal(darkDoc.documentElement.dataset.density, "default");
  assert.equal(darkDoc.documentElement.style.colorScheme, "dark");

  // Prototype pollution guard: __proto__ stored in localStorage falls back safely to bauhaus-light
  const protoDoc = {documentElement: {dataset: {}, style: {}}};
  vm.runInNewContext(scriptBody, {
    document: protoDoc,
    localStorage: {getItem: (k) => (k === "wb.theme" ? "toString" : null)},
  });
  assert.equal(protoDoc.documentElement.dataset.uiTheme, "light");
  assert.equal(protoDoc.documentElement.dataset.density, "compact");
});
