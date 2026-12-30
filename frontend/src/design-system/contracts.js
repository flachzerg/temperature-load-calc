/**
 * Design-system structural contracts for the five-layer Bauhaus Workbench component architecture.
 * Pure JS (zero React/DOM dependencies) so static verification scripts can import it directly.
 */

export const DESIGN_SYSTEM_VERSION = "1.0.0";
export const THEME_CONTRACT_VERSION = 1;

export const DENSITIES = Object.freeze(["compact", "default"]);
export const THEME_TYPES = Object.freeze(["light", "dark"]);

export const COMPONENT_LAYERS = Object.freeze({
  L1: Object.freeze({
    id: "L1",
    name: "Core Primitives",
    label: "L1 基础原语",
    description: "基于 Radix UI 与 --wb-* 语义令牌封装的 19 个原子基础控件",
  }),
  L2: Object.freeze({
    id: "L2",
    name: "Engineering Controls",
    label: "L2 工程控件",
    description: "工作台复用的工程数值输入、分段切换、统一下拉、提示与主题切换控件",
  }),
  L3: Object.freeze({
    id: "L3",
    name: "Layout Containers",
    label: "L3 布局容器",
    description: "四区平铺工作台壳层、拖拽分割条与紧凑顶栏容器",
  }),
  L4: Object.freeze({
    id: "L4",
    name: "Data Grids & Diagnostics",
    label: "L4 数据表格与诊断",
    description: "冻结列框桁合表、工况包络与结果诊断视图组件",
  }),
  L5: Object.freeze({
    id: "L5",
    name: "A2UI Primitives",
    label: "L5 A2UI 原语",
    description: "占位 Agent 侧栏、变更计划卡与工具总线交互原语",
  }),
});

export const LAYER_IDS = Object.freeze(Object.keys(COMPONENT_LAYERS));

/**
 * Validate a single component metadata entry in the five-layer registry.
 * @param {object} entry Registry descriptor.
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateRegistryEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== "object") {
    return {ok: false, errors: ["Registry entry must be an object"]};
  }
  if (typeof entry.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.id)) {
    errors.push(`Invalid component id: ${String(entry.id)}`);
  }
  if (!LAYER_IDS.includes(entry.layer)) {
    errors.push(`Invalid component layer for ${entry.id}: ${String(entry.layer)}`);
  }
  if (typeof entry.source !== "string" || !entry.source.trim()) {
    errors.push(`Missing source path for ${entry.id}`);
  }
  if (!Array.isArray(entry.exports) || entry.exports.length === 0) {
    errors.push(`Missing exported symbol list for ${entry.id}`);
  }
  for (const field of ["slots", "variants", "sizes"]) {
    if (!Array.isArray(entry[field]) || entry[field].some((item) => typeof item !== "string")) {
      errors.push(`Field "${field}" on ${entry.id} must be a string array`);
    }
  }
  return {ok: errors.length === 0, errors};
}
