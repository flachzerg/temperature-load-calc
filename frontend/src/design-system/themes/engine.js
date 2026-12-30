/**
 * VS Code-style runtime ThemeEngine for Bauhaus Workbench vNext.
 * Manages theme manifests, strict CSS-injection validation, :root <style id="wb-active-theme"> injection,
 * density switching, persistence, JSON import/export, and reactive subscriptions.
 */

import schema from "./schema.json" with {type: "json"};
import bauhausLight from "./presets/bauhaus-light.theme.json" with {type: "json"};
import tealPrecision from "./presets/teal-precision.theme.json" with {type: "json"};
import bauhausDark from "./presets/bauhaus-dark.theme.json" with {type: "json"};
import {auditThemeContrast, parseColor} from "./contrast.js";

export const DEFAULT_THEME_ID = "bauhaus-light";
export const STYLE_ELEMENT_ID = "wb-active-theme";
export const STORAGE_KEYS = Object.freeze({
  themeId: "wb.theme",
  density: "wb.density",
  customizations: "wb.theme.custom",
  customThemes: "wb.theme.registry",
});

export const BUILTIN_THEMES = Object.freeze([bauhausLight, tealPrecision, bauhausDark]);
export const BUILTIN_THEME_IDS = Object.freeze(BUILTIN_THEMES.map((item) => item.id));
export const REQUIRED_COLOR_KEYS = Object.freeze([...schema.properties.colors.required]);
export const REQUIRED_GEOMETRY_KEYS = Object.freeze([...schema.properties.geometry.required]);

const COLOR_KEY_SET = new Set(REQUIRED_COLOR_KEYS);
const GEOMETRY_KEY_SET = new Set(REQUIRED_GEOMETRY_KEYS);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UNSAFE_CSS_PATTERN = /[;{}<>\\]|\/\*|\*\/|@import|url\s*\(|expression\s*\(|javascript:|behavior\s*:|-moz-binding|[\r\n\u0000-\u001f]/i;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HSL_COLOR_PATTERN = /^hsla?\(\s*[0-9]{1,3}(?:\.[0-9]+)?(?:deg)?\s*[,\s]\s*[0-9]{1,3}(?:\.[0-9]+)?%\s*[,\s]\s*[0-9]{1,3}(?:\.[0-9]+)?%(?:\s*[,/]\s*(?:0|1|0?\.[0-9]+|[0-9]{1,3}%))?\s*\)$/;
const LENGTH_PATTERN = /^(?:0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em|%))$/;
const BORDER_PATTERN = /^[0-9]+(?:\.[0-9]+)?px\s+(?:solid|dashed|dotted)\s+(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([0-9.,%\s/]+\))$/;
const SINGLE_SHADOW_PATTERN = /^(?:inset\s+)?(?:-?[0-9]+(?:\.[0-9]+)?(?:px)?\s+){2,4}(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([0-9.,%\s/]+\))$/;
const LINEAR_GRADIENT_PATTERN = /^linear-gradient\(\s*[0-9]{1,3}(?:\.[0-9]+)?deg(?:\s*,\s*(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([0-9.,%\s/]+\))(?:\s+[0-9]{1,3}(?:\.[0-9]+)?%)?){2,6}\s*\)$/;

const DENSITY_PRESET_VARS = Object.freeze({
  compact: Object.freeze({
    "--wb-control-xs": "22px",
    "--wb-control-sm": "26px",
    "--wb-control-md": "28px",
    "--wb-control-lg": "34px",
    "--wb-table-cell-px": "8px",
    "--wb-table-cell-py": "4px",
  }),
  default: Object.freeze({
    "--wb-control-xs": "24px",
    "--wb-control-sm": "28px",
    "--wb-control-md": "32px",
    "--wb-control-lg": "38px",
    "--wb-table-cell-px": "12px",
    "--wb-table-cell-py": "6px",
  }),
});

/**
 * Convert a ThemeManifest color or geometry key into its canonical --wb-* CSS custom property name.
 * @param {string} key Manifest token key (e.g. "wb.bg.activeRow" or "radiusPane").
 * @returns {string} Canonical CSS variable name (e.g. "--wb-bg-active-row", "--wb-radius-pane").
 */
export function tokenKeyToCssVar(key) {
  const normalized = key.startsWith("wb.") ? key.slice(3) : key;
  const kebab = normalized
    .replace(/\./g, "-")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
  return `--wb-${kebab}`;
}

/**
 * Validate a single CSS color token against strict hex/rgb(a)/hsl(a) syntax and CSS-injection guards.
 * @param {unknown} value Candidate CSS color value.
 * @returns {boolean} True when safe and syntactically valid.
 */
export function isSafeCssColor(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || UNSAFE_CSS_PATTERN.test(trimmed)) return false;
  if (HEX_COLOR_PATTERN.test(trimmed)) return true;
  if (parseColor(trimmed) !== null) return true;
  return HSL_COLOR_PATTERN.test(trimmed);
}

/**
 * Validate a single geometry token value against its allowed CSS grammar.
 * @param {string} key Geometry property key from ThemeManifest.geometry.
 * @param {unknown} value Candidate CSS geometry value.
 * @returns {boolean} True when safe and syntactically valid for the slot.
 */
export function isSafeGeometryValue(key, value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 180 || UNSAFE_CSS_PATTERN.test(trimmed)) return false;

  if (key.startsWith("radius") || key.endsWith("Height")) {
    return LENGTH_PATTERN.test(trimmed);
  }
  if (key === "borderPane") {
    return BORDER_PATTERN.test(trimmed);
  }
  if (key.startsWith("shadow")) {
    if (trimmed === "none") return true;
    const parts = splitTopLevelCommas(trimmed);
    if (parts.length === 0 || parts.length > 4) return false;
    return parts.every((part) => SINGLE_SHADOW_PATTERN.test(part.trim()));
  }
  if (key === "gradientHeader") {
    return trimmed === "none" || LINEAR_GRADIENT_PATTERN.test(trimmed);
  }
  return false;
}

/**
 * Split a CSS value by commas outside parentheses.
 * @param {string} input Raw CSS value string.
 * @returns {string[]} Top-level comma-separated segments.
 */
function splitTopLevelCommas(input) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth < 0) return [];
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (depth !== 0) return [];
  parts.push(current);
  return parts;
}

/**
 * Guard against non-plain objects and prototype pollution keys.
 * @param {unknown} value Candidate object.
 * @returns {boolean} True when value is a plain JSON-compatible object.
 */
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validate a partial customizations object before applying overrides.
 * @param {unknown} customizations Candidate partial color/geometry/density overrides.
 * @returns {{colors: Record<string, string>, geometry: Record<string, string>, density?: "compact" | "default"}}
 */
export function validateCustomizations(customizations) {
  if (customizations == null) return {colors: {}, geometry: {}};
  if (!isPlainObject(customizations)) {
    throw new Error("主题自定义覆盖必须是对象");
  }
  const clean = {colors: {}, geometry: {}};
  if (customizations.density !== undefined) {
    if (customizations.density !== "compact" && customizations.density !== "default") {
      throw new Error(`无效的密度设置: ${String(customizations.density)}`);
    }
    clean.density = customizations.density;
  }
  if (customizations.colors !== undefined) {
    if (!isPlainObject(customizations.colors)) throw new Error("customizations.colors 必须是对象");
    for (const [key, value] of Object.entries(customizations.colors)) {
      if (FORBIDDEN_KEYS.has(key) || !COLOR_KEY_SET.has(key)) {
        throw new Error(`未登记的颜色令牌: ${key}`);
      }
      if (!isSafeCssColor(value)) {
        throw new Error(`非法的颜色值 (${key}): ${String(value)}`);
      }
      clean.colors[key] = value.trim();
    }
  }
  if (customizations.geometry !== undefined) {
    if (!isPlainObject(customizations.geometry)) throw new Error("customizations.geometry 必须是对象");
    for (const [key, value] of Object.entries(customizations.geometry)) {
      if (FORBIDDEN_KEYS.has(key) || !GEOMETRY_KEY_SET.has(key)) {
        throw new Error(`未登记的几何令牌: ${key}`);
      }
      if (!isSafeGeometryValue(key, value)) {
        throw new Error(`非法的几何值 (${key}): ${String(value)}`);
      }
      clean.geometry[key] = value.trim();
    }
  }
  return clean;
}

/**
 * Strictly validate a ThemeManifest against schema completeness, CSS injection guards, and WCAG AA contrast.
 * @param {unknown} manifest Candidate theme manifest.
 * @param {{checkContrast?: boolean, minContrast?: number}} [options] Validation options.
 * @returns {object} Sanitized deep-cloned manifest.
 */
export function validateThemeManifest(manifest, {checkContrast = true, minContrast = 4.5} = {}) {
  if (!isPlainObject(manifest)) {
    throw new Error("主题清单必须是 JSON 对象");
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`不支持的主题 schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  if (typeof manifest.id !== "string" || FORBIDDEN_KEYS.has(manifest.id) || !THEME_ID_PATTERN.test(manifest.id)) {
    throw new Error(`非法的主题 ID: ${String(manifest.id)}`);
  }
  for (const field of ["name", "label"]) {
    const text = manifest[field];
    if (typeof text !== "string" || !text.trim() || text.length > 80 || /[\r\n\u0000-\u001f<>]/.test(text)) {
      throw new Error(`非法的主题字段 ${field}`);
    }
  }
  if (manifest.description !== undefined) {
    if (typeof manifest.description !== "string" || manifest.description.length > 240 || /[\r\n\u0000-\u001f<>]/.test(manifest.description)) {
      throw new Error("非法的主题字段 description");
    }
  }
  if (manifest.type !== "light" && manifest.type !== "dark") {
    throw new Error(`非法的主题类型 type: ${String(manifest.type)}`);
  }
  if (manifest.density !== "compact" && manifest.density !== "default") {
    throw new Error(`非法的主题密度 density: ${String(manifest.density)}`);
  }

  if (!isPlainObject(manifest.colors)) {
    throw new Error("主题清单缺少 colors 对象");
  }
  const cleanColors = {};
  for (const key of Object.keys(manifest.colors)) {
    if (FORBIDDEN_KEYS.has(key) || !COLOR_KEY_SET.has(key)) {
      throw new Error(`主题包含未登记的颜色令牌: ${key}`);
    }
  }
  for (const key of REQUIRED_COLOR_KEYS) {
    const value = manifest.colors[key];
    if (!isSafeCssColor(value)) {
      throw new Error(`主题颜色令牌 ${key} 缺失或包含非法值: ${String(value)}`);
    }
    cleanColors[key] = value.trim();
  }

  if (!isPlainObject(manifest.geometry)) {
    throw new Error("主题清单缺少 geometry 对象");
  }
  const cleanGeometry = {};
  for (const key of Object.keys(manifest.geometry)) {
    if (FORBIDDEN_KEYS.has(key) || !GEOMETRY_KEY_SET.has(key)) {
      throw new Error(`主题包含未登记的几何令牌: ${key}`);
    }
  }
  for (const key of REQUIRED_GEOMETRY_KEYS) {
    const value = manifest.geometry[key];
    if (!isSafeGeometryValue(key, value)) {
      throw new Error(`主题几何令牌 ${key} 缺失或包含非法值: ${String(value)}`);
    }
    cleanGeometry[key] = value.trim();
  }

  const sanitized = {
    schemaVersion: 1,
    id: manifest.id,
    name: manifest.name.trim(),
    label: manifest.label.trim(),
    description: typeof manifest.description === "string" ? manifest.description.trim() : "",
    type: manifest.type,
    density: manifest.density,
    colors: cleanColors,
    geometry: cleanGeometry,
  };

  if (checkContrast) {
    const audit = auditThemeContrast(sanitized, minContrast);
    if (!audit.ok) {
      const sample = audit.failures
        .slice(0, 3)
        .map((item) => `${item.fg} on ${item.bg} (${item.ratio}:1)`)
        .join(", ");
      throw new Error(`主题 "${sanitized.id}" 未通过 WCAG AA (>= ${minContrast}:1) 对比度校验: ${sample}`);
    }
  }

  return sanitized;
}

/**
 * Build ergonomic grouped token accessors for Canvas, Envelope3D, Blueprint SVG, and React components.
 * @param {Record<string, string>} colors Resolved color token map.
 * @param {Record<string, string>} geometry Resolved geometry token map.
 * @param {{id: string, type: "light" | "dark", density: "compact" | "default"}} meta Active theme metadata.
 * @returns {object} Frozen grouped tokens object.
 */
function buildStructuredTokens(colors, geometry, meta) {
  return Object.freeze({
    id: meta.id,
    type: meta.type,
    density: meta.density,
    isDark: meta.type === "dark",
    bg: Object.freeze({
      canvas: colors["wb.bg.canvas"],
      surface: colors["wb.bg.surface"],
      subtle: colors["wb.bg.subtle"],
      muted: colors["wb.bg.muted"],
      elevated: colors["wb.bg.elevated"],
      selected: colors["wb.bg.selected"],
      tableHead: colors["wb.bg.tableHead"],
      rowAlt: colors["wb.bg.rowAlt"],
      rowHover: colors["wb.bg.rowHover"],
    }),
    ink: Object.freeze({
      primary: colors["wb.ink.primary"],
      secondary: colors["wb.ink.secondary"],
      muted: colors["wb.ink.muted"],
      disabled: colors["wb.ink.disabled"],
      accent: colors["wb.ink.accent"],
      inverse: colors["wb.ink.inverse"],
    }),
    border: Object.freeze({
      hairline: colors["wb.border.hairline"],
      strong: colors["wb.border.strong"],
      hover: colors["wb.border.hover"],
      input: colors["wb.border.input"],
      popover: colors["wb.border.popover"],
    }),
    brand: Object.freeze({
      primary: colors["wb.brand.primary"],
      primaryHover: colors["wb.brand.primaryHover"],
      primaryActive: colors["wb.brand.primaryActive"],
      primaryFg: colors["wb.brand.primaryFg"],
      ring: colors["wb.brand.ring"],
    }),
    status: Object.freeze({
      pass: colors["wb.status.pass"],
      passBg: colors["wb.status.passBg"],
      warn: colors["wb.status.warn"],
      warnBg: colors["wb.status.warnBg"],
      fail: colors["wb.status.fail"],
      failBg: colors["wb.status.failBg"],
      info: colors["wb.status.info"],
      infoBg: colors["wb.status.infoBg"],
    }),
    thermal: Object.freeze({
      hot: colors["wb.thermal.hot"],
      cold: colors["wb.thermal.cold"],
      neutral: colors["wb.thermal.neutral"],
    }),
    canvas: Object.freeze({
      bg: colors["wb.canvas.bg"],
      grid: colors["wb.canvas.grid"],
      minimapNode: colors["wb.canvas.minimapNode"],
      minimapChild: colors["wb.canvas.minimapChild"],
      minimapMask: colors["wb.canvas.minimapMask"],
    }),
    blueprint: Object.freeze({
      bg: colors["wb.blueprint.bg"],
      grid: colors["wb.blueprint.grid"],
      ink: colors["wb.blueprint.ink"],
      accent: colors["wb.blueprint.accent"],
    }),
    tooltip: Object.freeze({
      bg: colors["wb.tooltip.bg"],
      fg: colors["wb.tooltip.fg"],
      border: colors["wb.tooltip.border"],
      kbdBg: colors["wb.tooltip.kbdBg"],
      kbdFg: colors["wb.tooltip.kbdFg"],
      kbdBorder: colors["wb.tooltip.kbdBorder"],
    }),
    colors: Object.freeze({...colors}),
    geometry: Object.freeze({...geometry}),
  });
}

/**
 * Compile resolved colors, geometry, and density into a :root CSS variable map and CSS stylesheet text.
 * @param {Record<string, string>} colors Resolved color map.
 * @param {Record<string, string>} geometry Resolved geometry map.
 * @param {"light" | "dark"} type Theme color scheme.
 * @param {"compact" | "default"} density Active density mode.
 * @param {boolean} explicitDensity Whether user explicitly overrode the theme's default density.
 * @returns {{cssVars: Record<string, string>, cssText: string}}
 */
export function buildThemeCss(colors, geometry, type, density, explicitDensity = false) {
  const cssVars = {};
  for (const [key, value] of Object.entries(colors)) {
    cssVars[tokenKeyToCssVar(key)] = value;
  }
  for (const [key, value] of Object.entries(geometry)) {
    cssVars[tokenKeyToCssVar(key)] = value;
  }
  const densityDefaults = DENSITY_PRESET_VARS[density] ?? DENSITY_PRESET_VARS.compact;
  for (const [varName, value] of Object.entries(densityDefaults)) {
    cssVars[varName] = value;
  }
  if (explicitDensity) {
    if (density === "compact") {
      cssVars["--wb-control-input-height"] = "26px";
      cssVars["--wb-control-button-height"] = "28px";
      cssVars["--wb-table-head-height"] = "30px";
      cssVars["--wb-table-row-height"] = "28px";
    } else {
      cssVars["--wb-control-input-height"] = "32px";
      cssVars["--wb-control-button-height"] = "32px";
      cssVars["--wb-table-head-height"] = "36px";
      cssVars["--wb-table-row-height"] = "36px";
    }
  }

  const lines = [`  color-scheme: ${type};`];
  for (const [varName, value] of Object.entries(cssVars)) {
    lines.push(`  ${varName}: ${value};`);
  }
  const cssText = `:root {\n${lines.join("\n")}\n}\n`;
  return {cssVars: Object.freeze(cssVars), cssText};
}

/** Safely read localStorage or injected Storage without throwing under sandboxed origins. */
function safeStorageGet(storage, key) {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** Safely write localStorage or injected Storage without throwing under quota/privacy errors. */
function safeStorageSet(storage, key, value) {
  if (!storage) return;
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Ignore persistence errors in private browsing or restricted contexts.
  }
}

/**
 * Runtime VS Code-style ThemeEngine managing theme registration, DOM :root injection,
 * density overrides, JSON import/export, and React subscriber notifications.
 */
export class ThemeEngine {
  /**
   * @param {{
   *   presets?: object[],
   *   defaultThemeId?: string,
   *   documentRef?: Document | null,
   *   storageRef?: Storage | null,
   *   styleId?: string,
   * }} [options]
   */
  constructor({
    presets = BUILTIN_THEMES,
    defaultThemeId = DEFAULT_THEME_ID,
    documentRef = typeof document !== "undefined" ? document : null,
    storageRef = typeof localStorage !== "undefined" ? localStorage : null,
    styleId = STYLE_ELEMENT_ID,
  } = {}) {
    this._registry = new Map();
    this._builtinIds = new Set();
    this._listeners = new Set();
    this._document = documentRef;
    this._storage = storageRef;
    this._styleId = styleId;
    this._defaultThemeId = defaultThemeId;
    this._activeId = defaultThemeId;
    this._customizations = {colors: {}, geometry: {}};
    this._explicitDensity = null;
    this._snapshot = null;

    for (const preset of presets) {
      const validated = validateThemeManifest(preset);
      this._registry.set(validated.id, validated);
      this._builtinIds.add(validated.id);
    }

    this._restoreCustomThemes();
    this._hydrateFromStorage();
  }

  /** Restore previously imported custom themes from localStorage if valid. */
  _restoreCustomThemes() {
    const raw = safeStorageGet(this._storage, STORAGE_KEYS.customThemes);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        try {
          const validated = validateThemeManifest(item);
          if (!this._builtinIds.has(validated.id)) {
            this._registry.set(validated.id, validated);
          }
        } catch {
          // Drop malformed persisted theme entries silently.
        }
      }
    } catch {
      // Ignore malformed storage JSON.
    }
  }

  /** Persist custom (non-builtin) themes to storage. */
  _persistCustomThemes() {
    const custom = [];
    for (const [id, manifest] of this._registry.entries()) {
      if (!this._builtinIds.has(id)) custom.push(manifest);
    }
    safeStorageSet(
      this._storage,
      STORAGE_KEYS.customThemes,
      custom.length ? JSON.stringify(custom) : null,
    );
  }

  /** Initialize active theme state from persisted storage or default Bauhaus Light. */
  _hydrateFromStorage() {
    const storedId = safeStorageGet(this._storage, STORAGE_KEYS.themeId);
    const storedDensity = safeStorageGet(this._storage, STORAGE_KEYS.density);
    const storedCustomRaw = safeStorageGet(this._storage, STORAGE_KEYS.customizations);

    const targetId = storedId && this._registry.has(storedId) ? storedId : this._defaultThemeId;
    let custom = {colors: {}, geometry: {}};
    if (storedCustomRaw) {
      try {
        custom = validateCustomizations(JSON.parse(storedCustomRaw));
      } catch {
        custom = {colors: {}, geometry: {}};
      }
    }
    if (storedDensity === "compact" || storedDensity === "default") {
      custom.density = storedDensity;
    }
    this.applyTheme(targetId, custom, {persist: false});
  }

  /**
   * Register a theme manifest after strict schema, CSS-safety, and WCAG AA validation.
   * @param {object} manifest Candidate ThemeManifest.
   * @param {{persist?: boolean, checkContrast?: boolean}} [options]
   * @returns {object} Sanitized registered manifest.
   */
  registerTheme(manifest, {persist = false, checkContrast = true} = {}) {
    if (
      isPlainObject(manifest)
      && typeof manifest.id === "string"
      && (this._builtinIds.has(manifest.id) || BUILTIN_THEME_IDS.includes(manifest.id))
    ) {
      throw new Error(`内置主题 ID "${manifest.id}" 为保留标识，禁止覆盖`);
    }
    const validated = validateThemeManifest(manifest, {checkContrast});
    this._registry.set(validated.id, validated);
    if (persist) {
      this._persistCustomThemes();
    }
    if (this._activeId === validated.id) {
      this.applyTheme(validated.id, this._customizations, {persist: false});
    } else {
      this._emit();
    }
    return structuredClone(validated);
  }

  /**
   * List all registered theme manifests (built-ins first, followed by custom imported themes).
   * @returns {Array<object>} Cloned theme manifests.
   */
  listThemes() {
    return [...this._registry.values()].map((item) => ({
      ...item,
      isBuiltin: this._builtinIds.has(item.id),
    }));
  }

  /**
   * Retrieve a registered theme manifest by ID.
   * @param {string} id Theme identifier.
   * @returns {object | null} Cloned manifest or null.
   */
  getTheme(id) {
    const found = this._registry.get(id);
    return found ? structuredClone(found) : null;
  }

  /**
   * Apply a registered theme with optional safe color/geometry/density overrides.
   * Injects :root CSS custom properties into <style id="wb-active-theme"> and syncs <html> attributes.
   * @param {string} id Registered theme ID.
   * @param {object | null} [customizations] Optional partial overrides ({colors, geometry, density}).
   * @param {{persist?: boolean}} [options]
   * @returns {object} Immutable active theme snapshot.
   */
  applyTheme(id, customizations = null, {persist = true} = {}) {
    const base = this._registry.get(id);
    if (!base) {
      throw new Error(`未找到已注册的主题: ${String(id)}`);
    }
    const cleanCustom = validateCustomizations(customizations);
    const mergedColors = {...base.colors, ...cleanCustom.colors};
    const mergedGeometry = {...base.geometry, ...cleanCustom.geometry};
    const explicitDensity = cleanCustom.density ?? null;
    const effectiveDensity = explicitDensity ?? base.density;

    const {cssVars, cssText} = buildThemeCss(
      mergedColors,
      mergedGeometry,
      base.type,
      effectiveDensity,
      explicitDensity !== null,
    );

    this._activeId = base.id;
    this._customizations = {
      colors: {...cleanCustom.colors},
      geometry: {...cleanCustom.geometry},
    };
    this._explicitDensity = explicitDensity;

    const tokens = buildStructuredTokens(mergedColors, mergedGeometry, {
      id: base.id,
      type: base.type,
      density: effectiveDensity,
    });

    this._snapshot = Object.freeze({
      id: base.id,
      name: base.name,
      label: base.label,
      description: base.description,
      type: base.type,
      isDark: base.type === "dark",
      density: effectiveDensity,
      explicitDensity,
      manifest: base,
      colors: Object.freeze(mergedColors),
      geometry: Object.freeze(mergedGeometry),
      customizations: Object.freeze({
        colors: Object.freeze({...cleanCustom.colors}),
        geometry: Object.freeze({...cleanCustom.geometry}),
      }),
      cssVars,
      cssText,
      tokens,
    });

    this._syncDom(this._snapshot);

    if (persist) {
      safeStorageSet(this._storage, STORAGE_KEYS.themeId, base.id);
      safeStorageSet(this._storage, STORAGE_KEYS.density, explicitDensity);
      const hasOverrides = Object.keys(cleanCustom.colors).length > 0 || Object.keys(cleanCustom.geometry).length > 0;
      safeStorageSet(
        this._storage,
        STORAGE_KEYS.customizations,
        hasOverrides ? JSON.stringify({colors: cleanCustom.colors, geometry: cleanCustom.geometry}) : null,
      );
    }

    this._emit();
    return this._snapshot;
  }

  /**
   * Synchronize <style id="wb-active-theme"> and <html> data attributes/color-scheme.
   * Never uses innerHTML; assigns styleElement.textContent directly.
   * @param {object} snapshot Active theme snapshot.
   */
  _syncDom(snapshot) {
    const doc = this._document;
    if (!doc) return;

    const root = doc.documentElement;
    if (root) {
      if (root.dataset) {
        root.dataset.theme = snapshot.id;
        root.dataset.uiTheme = snapshot.type;
        root.dataset.density = snapshot.density;
      } else if (typeof root.setAttribute === "function") {
        root.setAttribute("data-theme", snapshot.id);
        root.setAttribute("data-ui-theme", snapshot.type);
        root.setAttribute("data-density", snapshot.density);
      }
      if (root.style) {
        root.style.colorScheme = snapshot.type;
        // Clear boot-script inline fallback colors so stylesheet :root tokens govern live switches.
        root.style.removeProperty?.("background");
        root.style.removeProperty?.("background-color");
        root.style.removeProperty?.("color");
      }
    }

    const colorSchemeMeta = doc.querySelector?.('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute("content", snapshot.type);
    }

    if (doc.head && typeof doc.getElementById === "function" && typeof doc.createElement === "function") {
      let styleEl = doc.getElementById(this._styleId);
      if (!styleEl) {
        styleEl = doc.createElement("style");
        styleEl.id = this._styleId;
        doc.head.appendChild(styleEl);
      }
      styleEl.textContent = snapshot.cssText;
    }
  }

  /**
   * Update workbench control/table density while preserving the active theme and custom overrides.
   * @param {"compact" | "default"} density Target density.
   * @returns {object} Updated active theme snapshot.
   */
  setDensity(density) {
    if (density !== "compact" && density !== "default") {
      throw new Error(`无效的密度模式: ${String(density)}`);
    }
    return this.applyTheme(this._activeId, {
      ...this._customizations,
      density,
    });
  }

  /**
   * Reset active theme, density, and custom overrides back to default Bauhaus Flat Light.
   * @returns {object} Reset active theme snapshot.
   */
  resetTheme() {
    return this.applyTheme(this._defaultThemeId, null, {persist: true});
  }

  /**
   * Return the current immutable active theme snapshot.
   * @returns {object}
   */
  getActiveTheme() {
    return this._snapshot;
  }

  /**
   * Subscribe to theme or registry changes.
   * @param {(snapshot: object) => void} listener Callback invoked on change.
   * @returns {() => void} Unsubscribe handle.
   */
  subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("ThemeEngine.subscribe listener 必须是函数");
    }
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  /** Notify all registered subscribers. */
  _emit() {
    for (const listener of this._listeners) {
      listener(this._snapshot);
    }
  }

  /**
   * Export a registered theme (defaulting to the active theme with any live customizations) as JSON.
   * @param {string} [id] Theme ID to export.
   * @returns {string} Formatted .theme.json text.
   */
  exportThemeJson(id = this._activeId) {
    const manifest = this._registry.get(id);
    if (!manifest) {
      throw new Error(`无法导出未注册的主题: ${String(id)}`);
    }
    const isCurrent = id === this._activeId && this._snapshot;
    const payload = {
      schemaVersion: 1,
      id: manifest.id,
      name: manifest.name,
      label: manifest.label,
      description: manifest.description,
      type: manifest.type,
      density: isCurrent ? this._snapshot.density : manifest.density,
      colors: isCurrent ? {...this._snapshot.colors} : {...manifest.colors},
      geometry: isCurrent ? {...this._snapshot.geometry} : {...manifest.geometry},
    };
    return JSON.stringify(payload, null, 2) + "\n";
  }

  /**
   * Parse, strictly validate (anti-CSS-injection XSS + schema + WCAG AA), register, and apply a .theme.json payload.
   * @param {string | object} raw JSON text or manifest object.
   * @param {{checkContrast?: boolean}} [options]
   * @returns {object} Active theme snapshot after switching to the imported theme.
   */
  importThemeJson(raw, {checkContrast = true} = {}) {
    let parsed;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch (cause) {
        throw new Error(`主题 JSON 解析失败: ${cause.message}`);
      }
    } else if (isPlainObject(raw)) {
      parsed = raw;
    } else {
      throw new Error("导入内容必须是 JSON 字符串或对象");
    }
    if (typeof parsed.id === "string" && (this._builtinIds.has(parsed.id) || BUILTIN_THEME_IDS.includes(parsed.id))) {
      throw new Error(`内置主题 ID "${parsed.id}" 为保留标识，禁止导入覆盖，请修改 id 后重试`);
    }
    const registered = this.registerTheme(parsed, {persist: true, checkContrast});
    return this.applyTheme(registered.id, null, {persist: true});
  }
}

/** Shared singleton ThemeEngine preloaded with bauhaus-light, teal-precision, and bauhaus-dark. */
export const themeEngine = new ThemeEngine();

export const registerTheme = (...args) => themeEngine.registerTheme(...args);
export const applyTheme = (...args) => themeEngine.applyTheme(...args);
export const getActiveTheme = () => themeEngine.getActiveTheme();
export const subscribe = (fn) => themeEngine.subscribe(fn);
export const exportThemeJson = (id) => themeEngine.exportThemeJson(id);
export const importThemeJson = (...args) => themeEngine.importThemeJson(...args);
export const listThemes = () => themeEngine.listThemes();
export const setDensity = (density) => themeEngine.setDensity(density);
export const resetTheme = () => themeEngine.resetTheme();
