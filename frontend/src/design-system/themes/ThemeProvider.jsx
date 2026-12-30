import React, {createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore} from "react";
import {DEFAULT_THEME_ID, themeEngine} from "./engine.js";

const ThemeContext = createContext(null);

/**
 * Subscribe a React component to a ThemeEngine instance without tearing.
 * @param {import("./engine.js").ThemeEngine} engine
 * @returns {object} Active theme snapshot.
 */
function useEngineSnapshot(engine) {
  return useSyncExternalStore(
    (onStoreChange) => engine.subscribe(onStoreChange),
    () => engine.getActiveTheme(),
    () => engine.getActiveTheme(),
  );
}

/**
 * Provide reactive VS Code-style workbench theming across the React tree and Radix Portals.
 * @param {{
 *   defaultTheme?: string,
 *   engine?: import("./engine.js").ThemeEngine,
 *   children: React.ReactNode,
 * }} props
 * @returns {React.JSX.Element}
 */
export function ThemeProvider({defaultTheme = DEFAULT_THEME_ID, engine = themeEngine, children}) {
  const snapshot = useEngineSnapshot(engine);

  useEffect(() => {
    const active = engine.getActiveTheme();
    if (!active) {
      engine.applyTheme(defaultTheme, null, {persist: false});
      return;
    }
    engine._syncDom(active);
  }, [engine, defaultTheme]);

  const apply = useCallback((id, customizations, options) => engine.applyTheme(id, customizations, options), [engine]);
  const register = useCallback((manifest, options) => engine.registerTheme(manifest, options), [engine]);
  const updateDensity = useCallback((density) => engine.setDensity(density), [engine]);
  const exportJson = useCallback((id) => engine.exportThemeJson(id), [engine]);
  const importJson = useCallback((raw, options) => engine.importThemeJson(raw, options), [engine]);
  const reset = useCallback(() => engine.resetTheme(), [engine]);

  const value = useMemo(() => ({
    engine,
    theme: snapshot,
    themeId: snapshot.id,
    density: snapshot.density,
    isDark: snapshot.isDark,
    tokens: snapshot.tokens,
    themes: engine.listThemes(),
    applyTheme: apply,
    registerTheme: register,
    setDensity: updateDensity,
    exportThemeJson: exportJson,
    importThemeJson: importJson,
    resetTheme: reset,
  }), [engine, snapshot, apply, register, updateDensity, exportJson, importJson, reset]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * Access the active theme state and ThemeEngine actions.
 * Falls back safely to the shared singleton engine when called outside <ThemeProvider>.
 * @returns {object}
 */
export function useTheme() {
  const ctx = useContext(ThemeContext);
  const fallbackSnapshot = useEngineSnapshot(themeEngine);
  if (ctx) return ctx;
  return {
    engine: themeEngine,
    theme: fallbackSnapshot,
    themeId: fallbackSnapshot.id,
    density: fallbackSnapshot.density,
    isDark: fallbackSnapshot.isDark,
    tokens: fallbackSnapshot.tokens,
    themes: themeEngine.listThemes(),
    applyTheme: (...args) => themeEngine.applyTheme(...args),
    registerTheme: (...args) => themeEngine.registerTheme(...args),
    setDensity: (density) => themeEngine.setDensity(density),
    exportThemeJson: (id) => themeEngine.exportThemeJson(id),
    importThemeJson: (...args) => themeEngine.importThemeJson(...args),
    resetTheme: () => themeEngine.resetTheme(),
  };
}

/**
 * Read reactive grouped color & geometry tokens for @xyflow/react, Envelope3D, and SVG blueprints.
 * @returns {object} Active theme structured tokens.
 */
export function useThemeTokens() {
  return useTheme().tokens;
}
