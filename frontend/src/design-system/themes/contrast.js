/**
 * WCAG 2.1 contrast calculation and theme accessibility audit utilities.
 * Zero external dependencies; usable in both browser runtime and Node CLI gates.
 */

/**
 * Parse a hex (#RGB, #RGBA, #RRGGBB, #RRGGBBAA) or rgb()/rgba() color string into RGBA components.
 * @param {string} input Raw CSS color value.
 * @returns {{r: number, g: number, b: number, a: number} | null} Parsed RGBA channels in [0..255] and alpha in [0..1].
 */
export function parseColor(input) {
  if (typeof input !== "string") return null;
  const value = input.trim();
  const hex = value.match(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) {
      const r = parseInt(digits[0] + digits[0], 16);
      const g = parseInt(digits[1] + digits[1], 16);
      const b = parseInt(digits[2] + digits[2], 16);
      const a = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) / 255 : 1;
      return {r, g, b, a};
    }
    const r = parseInt(digits.slice(0, 2), 16);
    const g = parseInt(digits.slice(2, 4), 16);
    const b = parseInt(digits.slice(4, 6), 16);
    const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return {r, g, b, a};
  }
  const rgba = value.match(
    /^rgba?\(\s*([0-9]{1,3}(?:\.[0-9]+)?)\s*[,\s]\s*([0-9]{1,3}(?:\.[0-9]+)?)\s*[,\s]\s*([0-9]{1,3}(?:\.[0-9]+)?)(?:\s*[,/]\s*([0-9]*\.?[0-9]+%?))?\s*\)$/,
  );
  if (rgba) {
    const r = Number(rgba[1]);
    const g = Number(rgba[2]);
    const b = Number(rgba[3]);
    let a = 1;
    if (rgba[4] !== undefined) {
      a = rgba[4].endsWith("%") ? Number(rgba[4].slice(0, -1)) / 100 : Number(rgba[4]);
    }
    if (r > 255 || g > 255 || b > 255 || a < 0 || a > 1 || Number.isNaN(a)) return null;
    return {r, g, b, a};
  }
  return null;
}

/**
 * Alpha-composite a translucent foreground color over an opaque background color.
 * @param {{r: number, g: number, b: number, a: number}} fg Foreground RGBA color.
 * @param {{r: number, g: number, b: number, a: number}} bg Background RGBA color.
 * @returns {{r: number, g: number, b: number, a: number}} Composited opaque RGB color.
 */
export function compositeOver(fg, bg) {
  const alpha = fg.a ?? 1;
  if (alpha >= 1) return {r: fg.r, g: fg.g, b: fg.b, a: 1};
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  };
}

/**
 * Linearize an 8-bit sRGB channel per WCAG 2.1 specification.
 * @param {number} channel Channel value in [0..255].
 * @returns {number} Linearized luminance component.
 */
function linearizeChannel(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * Compute WCAG 2.1 relative luminance for an RGB color.
 * @param {{r: number, g: number, b: number}} rgb Parsed RGB color.
 * @returns {number} Relative luminance in [0..1].
 */
export function relativeLuminance(rgb) {
  return (
    0.2126 * linearizeChannel(rgb.r)
    + 0.7152 * linearizeChannel(rgb.g)
    + 0.0722 * linearizeChannel(rgb.b)
  );
}

/**
 * Compute WCAG 2.1 contrast ratio between a foreground and background color.
 * @param {string} fgColor Foreground CSS color string.
 * @param {string} bgColor Background CSS color string.
 * @returns {number} Contrast ratio in [1..21], or NaN if either color is unparseable.
 */
export function contrastRatio(fgColor, bgColor) {
  const fg = parseColor(fgColor);
  const bg = parseColor(bgColor);
  if (!fg || !bg) return Number.NaN;
  const opaqueFg = compositeOver(fg, bg);
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pick the higher-contrast accessible ink color for an arbitrary swatch background.
 * @param {string} bgColor Background hex or rgb color.
 * @param {string} [darkInk] Preferred dark ink color.
 * @param {string} [lightInk] Preferred light ink color.
 * @returns {string} The ink color with higher WCAG 2.1 contrast against bgColor.
 */
export function pickAccessibleInk(bgColor, darkInk = "#0f172a", lightInk = "#ffffff") {
  const darkRatio = contrastRatio(darkInk, bgColor);
  const lightRatio = contrastRatio(lightInk, bgColor);
  if (Number.isNaN(darkRatio) || Number.isNaN(lightRatio)) return darkInk;
  return darkRatio >= lightRatio ? darkInk : lightInk;
}

/** Canonical foreground/background pairs audited for WCAG 2.1 AA (>= 4.5:1) in every theme. */
export const CONTRAST_PAIRS = Object.freeze([
  {label: "primary ink on surface", fg: "wb.ink.primary", bg: "wb.bg.surface"},
  {label: "primary ink on subtle", fg: "wb.ink.primary", bg: "wb.bg.subtle"},
  {label: "primary ink on canvas", fg: "wb.ink.primary", bg: "wb.bg.canvas"},
  {label: "primary ink on input", fg: "wb.ink.primary", bg: "wb.bg.input"},
  {label: "secondary ink on surface", fg: "wb.ink.secondary", bg: "wb.bg.surface"},
  {label: "secondary ink on table head", fg: "wb.ink.secondary", bg: "wb.bg.tableHead"},
  {label: "muted ink on surface", fg: "wb.ink.muted", bg: "wb.bg.surface"},
  {label: "muted ink on subtle", fg: "wb.ink.muted", bg: "wb.bg.subtle"},
  {label: "muted ink on muted surface", fg: "wb.ink.muted", bg: "wb.bg.muted"},
  {label: "accent ink on selected surface", fg: "wb.ink.accent", bg: "wb.bg.selected"},
  {label: "primary button label on brand", fg: "wb.brand.primaryFg", bg: "wb.brand.primary"},
  {label: "primary button label on brand hover", fg: "wb.brand.primaryFg", bg: "wb.brand.primaryHover"},
  {label: "tooltip text on tooltip surface", fg: "wb.tooltip.fg", bg: "wb.tooltip.bg"},
  {label: "tooltip kbd text on kbd cap", fg: "wb.tooltip.kbdFg", bg: "wb.tooltip.kbdBg"},
  {label: "pass ink on pass badge", fg: "wb.status.pass", bg: "wb.status.passBg"},
  {label: "pass ink on surface", fg: "wb.status.pass", bg: "wb.bg.surface"},
  {label: "warn ink on warn badge", fg: "wb.status.warn", bg: "wb.status.warnBg"},
  {label: "warn ink on surface", fg: "wb.status.warn", bg: "wb.bg.surface"},
  {label: "fail ink on fail badge", fg: "wb.status.fail", bg: "wb.status.failBg"},
  {label: "fail ink on invalid input", fg: "wb.status.fail", bg: "wb.status.invalidBg"},
  {label: "fail ink on surface", fg: "wb.status.fail", bg: "wb.bg.surface"},
  {label: "destructive button label on fail", fg: "wb.status.failFg", bg: "wb.status.fail"},
  {label: "info ink on info badge", fg: "wb.status.info", bg: "wb.status.infoBg"},
  {label: "info ink on surface", fg: "wb.status.info", bg: "wb.bg.surface"},
  {label: "thermal hot on surface", fg: "wb.thermal.hot", bg: "wb.bg.surface"},
  {label: "thermal cold on surface", fg: "wb.thermal.cold", bg: "wb.bg.surface"},
  {label: "thermal neutral on surface", fg: "wb.thermal.neutral", bg: "wb.bg.surface"},
  {label: "blueprint ink on blueprint bg", fg: "wb.blueprint.ink", bg: "wb.blueprint.bg"},
]);

/**
 * Audit all semantic contrast pairs of a ThemeManifest against a minimum WCAG ratio.
 * @param {{id?: string, colors?: Record<string, string>}} manifest Theme manifest to audit.
 * @param {number} [minRatio] Minimum acceptable contrast ratio (default 4.5 for WCAG 2.1 AA normal text).
 * @returns {{ok: boolean, minRatio: number, worstRatio: number, results: Array<{label: string, fg: string, bg: string, fgValue: string, bgValue: string, ratio: number, pass: boolean}>, failures: Array<object>}}
 */
export function auditThemeContrast(manifest, minRatio = 4.5) {
  const colors = manifest?.colors ?? {};
  const results = [];
  let worstRatio = Number.POSITIVE_INFINITY;

  for (const pair of CONTRAST_PAIRS) {
    const fgValue = colors[pair.fg];
    const bgValue = colors[pair.bg];
    const ratio = contrastRatio(fgValue, bgValue);
    const pass = Number.isFinite(ratio) && ratio >= minRatio;
    if (Number.isFinite(ratio) && ratio < worstRatio) worstRatio = ratio;
    results.push({
      label: pair.label,
      fg: pair.fg,
      bg: pair.bg,
      fgValue,
      bgValue,
      ratio: Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : 0,
      pass,
    });
  }

  const failures = results.filter((entry) => !entry.pass);
  return {
    ok: failures.length === 0,
    minRatio,
    worstRatio: Number.isFinite(worstRatio) ? Number(worstRatio.toFixed(2)) : 0,
    results,
    failures,
  };
}
