/**
 * Workbench Tool Bus and Dry-Run validation pipeline for Bauhaus Workbench vNext.
 * Exposes 7 atomic engineering tools with JSON Schema descriptors compatible with
 * MCP / Function Calling while keeping all edits pure, immutable, and gate-checked.
 */

import {
  get as getPathValue,
  makeRow,
  put as putPathValue,
  resolveEditor,
} from "../../domains/thermal_cabin/editor/editorModel.js";
import {
  AMBIENT_MODES,
  RECOVERY_FACTOR_MODES,
  SPEED_MODES,
  resolveOperatingPoint,
} from "../state/scenarioPhysics.js";

const LABEL_RE = /^(\d+)([A-Za-z]*)$/;
const CELSIUS_ZERO_K = 273.15;
const CABIN_ONLY_TOOLS = Object.freeze(new Set([
  "aircraft.insert_frames",
  "aircraft.patch_fields",
  "aircraft.recompute_stringers",
  "scenarios.upsert_or_generate",
]));
const RAW_SCENARIO_INPUT_KEYS = Object.freeze([
  "id",
  "label",
  "name",
  "weather",
  "mode",
  "altitude_m",
  "ambient_mode",
  "isa_delta_c",
  "speed_mode",
  "speed_value",
  "mach",
  "recovery_factor_mode",
  "recovery_factor",
  "skin_mode",
  "solar_mode",
  "cabin_c",
  "cabin_temp_overrides_c",
  "zone_temperatures",
  "ground_wind_speed_m_s",
  "cabin_pressure_pa",
  "cold",
  "ambient_is_skin",
]);
const DOMAIN_UNSUPPORTED_MESSAGE = "当前领域暂无专用 AI 变更工具";
const VNEXT_REQUIRED_MESSAGE = "当前机型为内置模板，请先点击「解锁分舱自由编辑」后再修改结构。";
const FORBIDDEN_PATH_SEGMENTS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
const ALLOWED_PATCH_ROOTS = Object.freeze(new Set(["model", "scenario_sets"]));

/** Return true when `project` carries a vnext-1 editable thermal_cabin model schema.
 * @param {object|null|undefined} project
 * @returns {boolean} */
export function isVNextEditableProject(project) {
  return Boolean(project?.model && typeof project.model === "object" && project.model.model_version === "vnext-1");
}

/** Validate a dot-path against allowlist, prototype-pollution guards, and array bounds before mutation.
 * @param {object} target
 * @param {string} rawPath
 * @returns {string} normalized safe path */
function validatePatchPath(target, rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new Error("补丁路径不能为空，必须为非空字符串。");
  }
  const path = normalizePath(rawPath);
  if (!path) {
    throw new Error(`补丁路径格式无效：${String(rawPath)}`);
  }
  const parts = path.split(".");
  for (const part of parts) {
    if (!part || FORBIDDEN_PATH_SEGMENTS.has(part)) {
      throw new Error(`禁止修改受保护的属性路径：${path}`);
    }
  }
  const root = parts[0];
  if (!ALLOWED_PATCH_ROOTS.has(root)) {
    throw new Error(`不允许通过补丁工具修改非授权字段路径：${path}（仅允许 model.* 或 scenario_sets.*）`);
  }
  if (root === "model" && !isVNextEditableProject(target)) {
    throw new Error(VNEXT_REQUIRED_MESSAGE);
  }
  // Verify intermediate array bounds and prevent sparse array holes or non-numeric array indices.
  let cur = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) {
        throw new Error(`数组路径索引无效（须为非负整数）：${path}`);
      }
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) {
        throw new Error(`数组路径越界：${path}（当前长度 ${cur.length}）`);
      }
      cur = cur[idx];
    } else if (cur && typeof cur === "object") {
      cur = cur[seg];
    } else if (cur !== undefined && cur !== null) {
      throw new Error(`路径中间节点非对象，无法写入：${path}`);
    } else {
      break;
    }
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(cur)) {
    if (!/^\d+$/.test(last)) {
      throw new Error(`数组目标索引无效（须为非负整数）：${path}`);
    }
    const idx = Number(last);
    if (idx < 0 || idx > cur.length) {
      throw new Error(`数组写入索引越界：${path}（当前长度 ${cur.length}）`);
    }
  }
  return path;
}

const INTERPOLATED_REQUIRED_KEYS = Object.freeze([
  "height_m",
  "thickness_m",
  "root_width_m",
  "perimeter_m",
  "perimeter_factor",
]);

const INTERPOLATED_OPTIONAL_KEYS = Object.freeze([
  "section_width_m",
  "section_height_m",
  "z_center_m",
]);

/** Human-readable Chinese metadata for common aircraft & scenario field paths. */
export const FIELD_LABELS = Object.freeze({
  "model.name": {label: "机型名称", unit: ""},
  "model.reference_datum_m": {label: "基准站位", unit: "m"},
  "model.floor_enabled": {label: "启用气密地板", unit: ""},
  "model.thermal_defaults.insulation_thickness_m": {label: "全机默认隔热层厚度", unit: "m"},
  "model.thermal_defaults.insulation_conductivity_w_m_k": {label: "全机默认隔热层导热系数", unit: "W/(m K)"},
  "model.thermal_defaults.skin_thickness_m": {label: "全机默认蒙皮厚度", unit: "m"},
  "model.thermal_defaults.liner_thickness_m": {label: "全机默认内饰板厚度", unit: "m"},
  "model.thermal_defaults.cabin_h_w_m2_k": {label: "舱内对流换热系数", unit: "W/(m² K)"},
  "skin_area.basis": {label: "蒙皮面积口径", unit: ""},
  "skin_area.value_m2": {label: "毛蒙皮面积", unit: "m²"},
  "wall.rib.clearance_m": {label: "隔框区域壁板腔深", unit: "m"},
  "wall.net_skin.clearance_m": {label: "纯蒙皮区域壁板腔深", unit: "m"},
  "wall.rib.insulation.thickness_m": {label: "肋片隔热层厚度", unit: "m"},
  "wall.net_skin.insulation.thickness_m": {label: "净蒙皮隔热层厚度", unit: "m"},
  spacing_to_next_m: {label: "框间距", unit: "m"},
  interpolated_spacing_m: {label: "插值框间距", unit: "m"},
  label: {label: "框号", unit: ""},
  height_m: {label: "框高", unit: "m"},
  thickness_m: {label: "厚度", unit: "m"},
  root_width_m: {label: "根宽", unit: "m"},
  perimeter_m: {label: "框周长", unit: "m"},
  total_length_m: {label: "长桁有效总长", unit: "m"},
  crossings: {label: "跨框交叉数", unit: ""},
  count: {label: "根数", unit: ""},
  altitude_m: {label: "飞行高度", unit: "m"},
  ambient_c: {label: "环境温度", unit: "°C"},
  skin_c: {label: "蒙皮恢复温度", unit: "°C"},
  cabin_c: {label: "舱内设定温度", unit: "°C"},
  mach: {label: "马赫数 Ma", unit: ""},
  recovery_factor: {label: "集总恢复因子 f", unit: ""},
  solar_irradiance_w_m2: {label: "太阳辐照度", unit: "W/m²"},
});

/** JSON Schema definitions for all 7 atomic Workbench Tool Bus tools (MCP / Function Calling ready). */
export const WORKBENCH_TOOL_SCHEMAS = Object.freeze([
  {
    name: "workbench.get_context",
    description: "读取当前工作台只读快照摘要，包括机型名称、修订号、框数、舱段数、工况数及脏态。",
    category: "observe",
    mutates: null,
    inputSchema: {
      type: "object",
      properties: {
        include_frames: {type: "boolean", description: "是否附带隔框号摘要列表"},
        include_scenarios: {type: "boolean", description: "是否附带工况标签列表"},
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        model_name: {type: "string"},
        revision: {type: "integer"},
        frame_count: {type: "integer"},
        segment_count: {type: "integer"},
        scenario_count: {type: "integer"},
        active_case_id: {type: ["string", "null"]},
        design_dirty: {type: "boolean"},
        calc_stale: {type: "boolean"},
      },
      required: ["model_name", "revision", "frame_count", "segment_count", "scenario_count"],
    },
  },
  {
    name: "aircraft.insert_frames",
    description: "在指定隔框后插入新隔框并顺延后续框号，支持等分间距或加长机身。",
    category: "aircraft",
    mutates: "model",
    inputSchema: {
      type: "object",
      properties: {
        after_frame_id: {type: "string", description: "目标前驱隔框标识"},
        after_frame_label: {type: "string", description: "目标前驱隔框号（如 15）"},
        after_index: {type: "integer", minimum: 0, description: "目标前驱隔框下标"},
        count: {type: "integer", minimum: 1, description: "插入框数量"},
        mode: {
          type: "string",
          enum: ["split_interval", "insert_spacing", "shift_renumber", "local_subdivide"],
          description: "等分原间距，或按指定间距加长机身",
        },
        spacing_m: {type: "number", exclusiveMinimum: 0, description: "加长模式下的单跨间距 (m)"},
        section_mode: {type: "string", enum: ["interpolate", "copy_prev"], description: "新框截面继承方式"},
        renumber_policy: {
          type: "string",
          enum: ["shift_following_numeric", "keep_labels"],
          description: "默认顺延后续数字框号",
        },
      },
      required: ["count"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        inserted_frame_ids: {type: "array", items: {type: "string"}},
        inserted_labels: {type: "array", items: {type: "string"}},
        renumbered: {type: "array", items: {type: "object"}},
        delta_length_m: {type: "number"},
      },
      required: ["inserted_frame_ids", "inserted_labels", "renumbered", "delta_length_m"],
    },
  },
  {
    name: "aircraft.patch_fields",
    description: "按点路径批量修改机体参数并生成带中文标签与单位的字段级 FieldDiff。",
    category: "aircraft",
    mutates: "model",
    inputSchema: {
      type: "object",
      properties: {
        patches: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              path: {type: "string", description: "点路径或下标路径，如 model.thermal_defaults.insulation_thickness_m"},
              value: {description: "新值"},
              label: {type: "string", description: "可选中文显示标签"},
              unit: {type: "string", description: "可选物理单位"},
              reason: {type: "string", description: "变更原因"},
            },
            required: ["path", "value"],
          },
        },
      },
      required: ["patches"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        patches: {type: "array", items: {type: "object"}},
      },
      required: ["patches"],
    },
  },
  {
    name: "aircraft.recompute_stringers",
    description: "按起止框舱段长度与归属框数重算典型长桁有效总长 total_length_m 与跨框交叉数 crossings。",
    category: "aircraft",
    mutates: "model",
    inputSchema: {
      type: "object",
      properties: {
        segment_id: {type: "string", description: "可选舱段标识；省略时重算全部舱段"},
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        updated_count: {type: "integer"},
        patches: {type: "array", items: {type: "object"}},
      },
      required: ["updated_count", "patches"],
    },
  },
  {
    name: "scenarios.upsert_or_generate",
    description: "新增或更新单条工况，自动计算环境温度、蒙皮恢复温度与太阳辐照度。",
    category: "scenarios",
    mutates: "scenarios",
    inputSchema: {
      type: "object",
      properties: {
        scenario_set_id: {type: "string", description: "目标工况包标识"},
        scenario: {
          type: "object",
          properties: {
            id: {type: "string"},
            name: {type: "string"},
            label: {type: "string"},
            mode: {type: "string", enum: ["flight", "ground"]},
            altitude_m: {type: "number"},
            ambient_mode: {type: "string", enum: ["specified", "isa_offset"]},
            ambient_c: {type: "number"},
            isa_delta_c: {type: "number"},
            speed_mode: {type: "string", enum: ["mach", "tas_ms", "tas_kmh", "tas_kt"]},
            speed_value: {type: "number"},
            mach: {type: "number"},
            recovery_factor_mode: {type: "string", enum: ["fixed", "handoff_table", "handoff_poly"]},
            recovery_factor: {type: "number"},
            skin_mode: {type: "string", enum: ["recovery", "ambient", "specified"]},
            skin_c: {type: "number"},
            solar_mode: {type: "string"},
            cabin_c: {type: "number"},
            cabin_temp_overrides_c: {type: "object"},
            cold: {type: "boolean"},
            solar_irradiance_w_m2: {type: "number"},
          },
        },
        scenarios: {type: "array", items: {type: "object"}},
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        upserted_ids: {type: "array", items: {type: "string"}},
        derived_points: {type: "array", items: {type: "object"}},
      },
      required: ["upserted_ids", "derived_points"],
    },
  },
  {
    name: "workbench.save_and_calculate",
    description: "编排保存当前机体修改为新修订并立即触发全包线热载荷重算。",
    category: "orchestration",
    mutates: "orchestration",
    inputSchema: {
      type: "object",
      properties: {
        reason: {type: "string", description: "保存并计算的原因说明"},
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        postCommitAction: {type: "string", enum: ["save_and_calculate"]},
      },
      required: ["postCommitAction"],
    },
  },
  {
    name: "workbench.focus_entity",
    description: "定位并高亮目标部件（隔框、舱段、长桁、窗组或工况），不修改数据。",
    category: "observe",
    mutates: null,
    inputSchema: {
      type: "object",
      properties: {
        entity_type: {type: "string", enum: ["frame", "segment", "stringer", "window", "scenario", "field"]},
        entity_id: {type: "string"},
        label: {type: "string"},
        path: {type: "string"},
        step: {type: "integer"},
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        focused: {type: "object"},
      },
      required: ["focused"],
    },
  },
]);

/** Return a rounded finite number for readable diffs without changing physics values. */
function roundDisplay(value, digits = 4) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Generate a UUID string safely in browser and Node environments. */
function nextUuid(prefix = "id") {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Normalize bracket indices such as segments[0] into dot notation segments.0. */
function normalizePath(path) {
  return String(path ?? "")
    .trim()
    .replace(/\[(\d+)\]/g, ".$1")
    .replace(/^\.+/, "");
}

/** Look up default Chinese label and unit metadata for a given path. */
export function formatFieldLabel(path) {
  const norm = normalizePath(path);
  if (FIELD_LABELS[norm]) return FIELD_LABELS[norm];
  const segments = norm.split(".");
  const tail2 = segments.slice(-2).join(".");
  const tail3 = segments.slice(-3).join(".");
  const tail1 = segments[segments.length - 1];
  if (FIELD_LABELS[tail3]) return FIELD_LABELS[tail3];
  if (FIELD_LABELS[tail2]) return FIELD_LABELS[tail2];
  if (FIELD_LABELS[tail1]) return FIELD_LABELS[tail1];
  return {label: norm || "参数", unit: ""};
}

/** Resolve effective forward spacing of a frame station. */
function effectiveSpacing(frame) {
  const direct = frame?.spacing_to_next_m;
  if (Number.isFinite(direct) && direct > 0) return Number(direct);
  const interp = frame?.interpolated_spacing_m;
  if (Number.isFinite(interp) && interp > 0) return Number(interp);
  return null;
}

/** Shift the leading integer portion of a frame label by delta (preserves optional suffix). */
function shiftFrameLabel(label, delta) {
  const match = LABEL_RE.exec(String(label ?? "").trim());
  if (!match) return String(label ?? "");
  const shifted = Number(match[1]) + delta;
  if (!Number.isFinite(shifted) || shifted < 0) return String(label ?? "");
  return `${shifted}${match[2]}`;
}

/** Build pure numeric labels for newly inserted frames (never generates 1a/1b). */
function buildInsertedLabels(prevLabel, count, policy) {
  const clean = String(prevLabel ?? "").trim();
  const match = LABEL_RE.exec(clean);
  if (policy === "shift_following_numeric" && match) {
    const base = Number(match[1]);
    return Array.from({length: count}, (_, k) => String(base + k + 1));
  }
  return Array.from({length: count}, (_, k) => `${clean}-${k + 1}`);
}

/** Check whether a value is a strict finite number (rejecting strings, booleans, null, NaN). */
function isStrictFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** Normalize raw scenario input solely for calling `resolveOperatingPoint`. */
function toPhysicsInput(scenario = {}) {
  const input = {...scenario};
  if (input.ambient_mode === "direct") {
    input.ambient_mode = "specified";
  } else if (input.ambient_mode == null && input.ambient_c == null && input.skin_c == null) {
    input.ambient_mode = "isa_offset";
    if (input.isa_delta_c === undefined) input.isa_delta_c = 0;
  }
  return input;
}

/**
 * Derive operating-point preview by delegating directly to the canonical physics engine
 * `resolveOperatingPoint` (zero duplicated physics math).
 * @param {object} scenario Raw or partial scenario object.
 * @returns {object} Canonical operating-point resolution with display-friendly `recovery_factor` alias.
 */
export function deriveOperatingPoint(scenario = {}) {
  const resolved = resolveOperatingPoint(toPhysicsInput(scenario));
  return {
    ...resolved,
    recovery_factor: resolved.recovery_factor_effective,
  };
}

/**
 * Build a clean persisted scenario row containing ONLY raw user inputs.
 * Never writes derived `skin_c`, derived `solar_irradiance_w_m2`, or derived `ambient_c`
 * (when `ambient_mode === "isa_offset"`).
 */
function buildPersistedScenarioRow(prevRow, rawItem, {id, label}) {
  const base = prevRow ? structuredClone(prevRow) : {};
  const row = {...base};
  for (const key of RAW_SCENARIO_INPUT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawItem, key)) {
      const value = rawItem[key];
      if (value === undefined) delete row[key];
      else row[key] = structuredClone(value);
    }
  }
  row.id = id;
  row.label = label;

  const hasRawAmbientMode = Object.prototype.hasOwnProperty.call(rawItem, "ambient_mode")
    && rawItem.ambient_mode !== undefined;
  const hasRawAmbientC = Object.prototype.hasOwnProperty.call(rawItem, "ambient_c");
  const hasExplicitAmbientC = hasRawAmbientC && rawItem.ambient_c !== undefined;
  const hasExplicitIsaDelta = Object.prototype.hasOwnProperty.call(rawItem, "isa_delta_c")
    && rawItem.isa_delta_c !== undefined
    && rawItem.isa_delta_c !== null;
  const prevHasFiniteAmbient = prevRow != null && isStrictFiniteNumber(prevRow.ambient_c);

  let ambientMode;
  if (hasRawAmbientMode) {
    ambientMode = rawItem.ambient_mode;
  } else if (row.ambient_mode != null) {
    if (hasExplicitAmbientC && !hasExplicitIsaDelta && row.ambient_mode === "isa_offset") {
      ambientMode = "specified";
      row.ambient_mode = "specified";
    } else if (hasExplicitIsaDelta && !hasExplicitAmbientC && (row.ambient_mode === "specified" || row.ambient_mode === "direct")) {
      ambientMode = "isa_offset";
      row.ambient_mode = "isa_offset";
    } else {
      ambientMode = row.ambient_mode;
    }
  } else if (hasExplicitAmbientC) {
    ambientMode = "specified";
  } else if (hasExplicitIsaDelta) {
    ambientMode = "isa_offset";
    row.ambient_mode = "isa_offset";
  } else if (prevHasFiniteAmbient && !hasRawAmbientC) {
    ambientMode = "specified";
  } else {
    ambientMode = "isa_offset";
    row.ambient_mode = "isa_offset";
  }

  if (ambientMode === "isa_offset") {
    delete row.ambient_c;
  } else if (ambientMode === "specified" || ambientMode === "direct") {
    if (hasRawAmbientC) {
      if (rawItem.ambient_c === undefined) delete row.ambient_c;
      else row.ambient_c = rawItem.ambient_c;
    }
  }

  if (row.mode === "ground") {
    row.mach = null;
    delete row.speed_value;
    delete row.speed_mode;
  }

  const rfMode = row.recovery_factor_mode;
  if (rfMode && rfMode !== "fixed" && !Object.prototype.hasOwnProperty.call(rawItem, "recovery_factor")) {
    delete row.recovery_factor;
  }

  // Only persist explicit user-requested skin_c / solar_irradiance_w_m2 overrides.
  const hasExplicitSkin = Object.prototype.hasOwnProperty.call(rawItem, "skin_c")
    && rawItem.skin_c !== undefined
    && rawItem.skin_c !== null;
  if (hasExplicitSkin && (rawItem.skin_mode === "specified" || !rawItem.skin_mode)) {
    row.skin_c = rawItem.skin_c;
  } else if (rawItem.skin_mode && rawItem.skin_mode !== "specified") {
    delete row.skin_c;
  } else if (!prevRow || !Object.prototype.hasOwnProperty.call(prevRow, "skin_c")) {
    delete row.skin_c;
  }

  const hasExplicitSolar = Object.prototype.hasOwnProperty.call(rawItem, "solar_irradiance_w_m2")
    && rawItem.solar_irradiance_w_m2 !== undefined
    && rawItem.solar_irradiance_w_m2 !== null;
  if (hasExplicitSolar) {
    row.solar_irradiance_w_m2 = rawItem.solar_irradiance_w_m2;
  } else if (rawItem.solar_mode && rawItem.solar_mode !== "specified") {
    delete row.solar_irradiance_w_m2;
  } else if (!prevRow || !Object.prototype.hasOwnProperty.call(prevRow, "solar_irradiance_w_m2")) {
    delete row.solar_irradiance_w_m2;
  }

  return row;
}

/**
 * Validate a single scenario object for Dry-Run gating.
 * Returns blocking `error` diagnostics for out-of-range / NaN / invalid physics fields.
 */
function validateScenarioEntry(scenario, setIdx, caseIdx) {
  const errors = [];
  const basePath = `scenario_sets.${setIdx}.scenarios.${caseIdx}`;
  const label = scenario?.label || scenario?.name || scenario?.id || `工况 ${caseIdx + 1}`;
  const pushErr = (field, message) => {
    errors.push({
      severity: "error",
      message: `工况「${label}」${message}`,
      path: field ? `${basePath}.${field}` : basePath,
      step: 6,
    });
  };

  if (!scenario || typeof scenario !== "object") {
    pushErr("", "数据格式无效，必须为对象。");
    return errors;
  }

  const alt = scenario.altitude_m;
  if (alt === undefined || alt === null || !isStrictFiniteNumber(alt) || alt < -500 || alt > 25000) {
    pushErr("altitude_m", `高度 altitude_m 须为 [-500, 25000] m 内的有限数值，收到 ${String(alt)}。`);
  }

  const mode = scenario.mode ?? (
    (Number(scenario.mach) > 0 || Number(scenario.speed_value) > 0) ? "flight" : "ground"
  );
  if (mode !== "ground" && mode !== "flight") {
    pushErr("mode", `模式 mode 须为 ground 或 flight，收到 ${String(mode)}。`);
  }

  const ambientMode = scenario.ambient_mode ?? (scenario.ambient_c != null ? "specified" : "isa_offset");
  const normalizedAmbientMode = ambientMode === "direct" ? "specified" : ambientMode;
  if (!AMBIENT_MODES.includes(normalizedAmbientMode)) {
    pushErr("ambient_mode", `环境温度模式无效：${String(ambientMode)}。`);
  } else if (normalizedAmbientMode === "isa_offset") {
    const delta = scenario.isa_delta_c ?? 0;
    if (!isStrictFiniteNumber(delta) || delta < -120 || delta > 120) {
      pushErr("isa_delta_c", `ISA 温差 isa_delta_c 须为 [-120, 120] °C 内的有限数值，收到 ${String(delta)}。`);
    }
  } else {
    const amb = scenario.ambient_c ?? scenario.skin_c;
    if (!isStrictFiniteNumber(amb) || amb < -CELSIUS_ZERO_K) {
      pushErr("ambient_c", `环境温度 ambient_c 须为大于等于 -273.15 °C 的有限数值，收到 ${String(amb)}。`);
    }
  }

  if (scenario.speed_mode !== undefined && scenario.speed_mode !== null && !SPEED_MODES.includes(scenario.speed_mode)) {
    pushErr("speed_mode", `速度模式 speed_mode 无效：${String(scenario.speed_mode)}。`);
  }

  if (mode === "flight") {
    if (scenario.speed_value !== undefined && scenario.speed_value !== null && scenario.speed_value !== "") {
      if (!isStrictFiniteNumber(scenario.speed_value) || scenario.speed_value < 0) {
        pushErr("speed_value", `速度值 speed_value 须为非负有限数值，收到 ${String(scenario.speed_value)}。`);
      } else if ((scenario.speed_mode ?? "mach") === "mach" && scenario.speed_value > 5) {
        pushErr("speed_value", `马赫数须为 [0, 5] 内的有限数值，收到 ${String(scenario.speed_value)}。`);
      }
    }
    if (scenario.mach !== undefined && scenario.mach !== null && scenario.mach !== "") {
      if (!isStrictFiniteNumber(scenario.mach) || scenario.mach < 0 || scenario.mach > 5) {
        pushErr("mach", `马赫数 mach 须为 [0, 5] 内的有限数值，收到 ${String(scenario.mach)}。`);
      }
    }
  }

  const rfMode = scenario.recovery_factor_mode ?? "handoff_table";
  if (!RECOVERY_FACTOR_MODES.includes(rfMode)) {
    pushErr("recovery_factor_mode", `恢复因子模式 recovery_factor_mode 无效：${String(rfMode)}。`);
  }
  if (scenario.recovery_factor !== undefined && scenario.recovery_factor !== null && scenario.recovery_factor !== "") {
    if (!isStrictFiniteNumber(scenario.recovery_factor) || scenario.recovery_factor < 0 || scenario.recovery_factor > 2) {
      pushErr("recovery_factor", `集总恢复因子 recovery_factor 须为 [0, 2] 内的有限数值，收到 ${String(scenario.recovery_factor)}。`);
    }
  }

  if (scenario.skin_c !== undefined && scenario.skin_c !== null && scenario.skin_c !== "") {
    if (!isStrictFiniteNumber(scenario.skin_c) || scenario.skin_c < -CELSIUS_ZERO_K) {
      pushErr("skin_c", `蒙皮温度 skin_c 须为大于等于 -273.15 °C 的有限数值，收到 ${String(scenario.skin_c)}。`);
    }
  }

  if (scenario.solar_irradiance_w_m2 !== undefined && scenario.solar_irradiance_w_m2 !== null && scenario.solar_irradiance_w_m2 !== "") {
    if (!isStrictFiniteNumber(scenario.solar_irradiance_w_m2) || scenario.solar_irradiance_w_m2 < 0) {
      pushErr("solar_irradiance_w_m2", `太阳辐照度 solar_irradiance_w_m2 须为非负有限数值，收到 ${String(scenario.solar_irradiance_w_m2)}。`);
    }
  }

  if (scenario.cabin_c !== undefined && scenario.cabin_c !== null && scenario.cabin_c !== "") {
    if (!isStrictFiniteNumber(scenario.cabin_c) || scenario.cabin_c < -CELSIUS_ZERO_K) {
      pushErr("cabin_c", `舱温 cabin_c 须为大于等于 -273.15 °C 的有限数值，收到 ${String(scenario.cabin_c)}。`);
    }
  }

  if (errors.length === 0) {
    try {
      const resolved = resolveOperatingPoint(toPhysicsInput(scenario));
      if (!Number.isFinite(resolved.T_env_c) || !Number.isFinite(resolved.T_skin_c) || !Number.isFinite(resolved.q_solar_w_m2)) {
        pushErr("", "物理推导结果包含非有限数值（NaN/Infinity）。");
      } else if (resolved.mach > 5) {
        pushErr("speed_value", `换算马赫数 Ma=${roundDisplay(resolved.mach, 3)} 超出允许上限 5。`);
      }
    } catch (error) {
      pushErr("", error instanceof Error ? error.message : String(error));
    }
  }

  return errors;
}

/** Validate all scenarios in the mutated scenario sets (or all sets if none specified).
 * Always checks structural integrity of `scenario_sets` and every set's `scenarios` array
 * so generic patches cannot bypass validation by corrupting container types.
 */
function validateMutatedScenarios(stagedProject, mutatedSetIndices = []) {
  const diagnostics = [];
  if (!Array.isArray(stagedProject?.scenario_sets)) {
    diagnostics.push({
      severity: "error",
      message: "工况包列表 scenario_sets 必须为数组。",
      path: "scenario_sets",
      step: 6,
    });
    return diagnostics;
  }
  const sets = stagedProject.scenario_sets;
  if (sets.length === 0) {
    diagnostics.push({
      severity: "error",
      message: "工况包列表 scenario_sets 至少需要保留 1 个工况包。",
      path: "scenario_sets",
      step: 6,
    });
    return diagnostics;
  }
  const validatedSetIndices = new Set(
    mutatedSetIndices.length > 0 ? mutatedSetIndices : sets.map((_, i) => i),
  );
  // Always structurally check every existing scenario set, plus any explicitly patched out-of-range index.
  const allIndices = new Set([...sets.map((_, i) => i), ...validatedSetIndices]);
  for (const setIdx of [...allIndices].sort((a, b) => a - b)) {
    const pack = sets[setIdx];
    if (!pack || typeof pack !== "object" || Array.isArray(pack)) {
      diagnostics.push({
        severity: "error",
        message: `工况包 scenario_sets.${setIdx} 数据格式无效，必须为对象。`,
        path: `scenario_sets.${setIdx}`,
        step: 6,
      });
      continue;
    }
    if (!Array.isArray(pack.scenarios)) {
      diagnostics.push({
        severity: "error",
        message: `工况包「${pack.name || pack.id || setIdx}」的 scenarios 必须为数组。`,
        path: `scenario_sets.${setIdx}.scenarios`,
        step: 6,
      });
      continue;
    }
    if (validatedSetIndices.has(setIdx)) {
      if (pack.scenarios.length === 0) {
        diagnostics.push({
          severity: "error",
          message: `工况包「${pack.name || pack.id || setIdx}」至少需要保留 1 条工况。`,
          path: `scenario_sets.${setIdx}.scenarios`,
          step: 6,
        });
      } else {
        pack.scenarios.forEach((sc, caseIdx) => {
          diagnostics.push(...validateScenarioEntry(sc, setIdx, caseIdx));
        });
      }
    }
  }
  return diagnostics;
}

/**
 * Pure in-memory frame insertion preserving every existing frame UUID and shifting pure numeric labels.
 * Supports both interval splitting (`split_interval` / `local_subdivide`) and spacing extension
 * (`insert_spacing` / `shift_renumber`). Never generates legacy `1a/1b` labels.
 * @param {object} model Aircraft model object (never mutated).
 * @param {object} args Insertion parameters.
 * @returns {{model: object, summary: object, patches: object[], affectedEntities: object[], warnings: object[]}}
 */
export function insertFramesShiftRenumber(model, args = {}) {
  const nextModel = structuredClone(model ?? {});
  const frames = [...(nextModel.frame_stations ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (frames.length === 0) {
    throw new Error("当前模型不包含任何隔框，无法插入新隔框。");
  }

  const rawCount = args.count === undefined ? 1 : args.count;
  if (typeof rawCount !== "number" || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > 50) {
    throw new Error("插入数量 count 必须为 1 至 50 的整数（不接受小数或字符串）。");
  }
  const count = rawCount;

  let idx = -1;
  if (args.after_frame_id) {
    idx = frames.findIndex((f) => f.id === args.after_frame_id);
  } else if (args.after_frame_label != null) {
    idx = frames.findIndex((f) => String(f.label).trim() === String(args.after_frame_label).trim());
  } else if (Number.isInteger(args.after_index)) {
    idx = Math.max(0, Math.min(frames.length - 1, args.after_index));
  } else {
    idx = Math.floor((frames.length - 1) / 2);
  }
  if (idx < 0 || idx >= frames.length) {
    throw new Error(`未找到目标隔框：${String(args.after_frame_id ?? args.after_frame_label ?? args.after_index)}`);
  }

  const rawMode = String(args.mode ?? "split_interval");
  const isSplit = rawMode === "split_interval" || rawMode === "local_subdivide" || rawMode === "split";
  const sectionMode = args.section_mode === "copy_prev" ? "copy_prev" : "interpolate";
  const renumberPolicy = args.renumber_policy === "keep_labels" ? "keep_labels" : "shift_following_numeric";

  const prev = frames[idx];
  const nxt = idx + 1 < frames.length ? frames[idx + 1] : null;
  const origSpacing = effectiveSpacing(prev);
  const existingIds = new Set(frames.map((f) => f.id));
  const hasStationRole = frames.some((f) => f.station_role != null);

  let stepSpacing = null;
  let deltaLengthM = 0;
  let insertedSpacings = [];
  const warnings = [];
  const patches = [];

  if (isSplit) {
    if (!nxt) {
      throw new Error("等分间距模式不能在最后一框之后插入，请改用顺延间距模式。");
    }
    if (origSpacing == null || origSpacing <= 0) {
      throw new Error("目标区间缺少有效框间距，无法等分插入。");
    }
    // Split mode ALWAYS subdivides the existing effective spacing so total fuselage length is strictly unchanged.
    stepSpacing = origSpacing / (count + 1);
    deltaLengthM = 0;
    const oldVal = roundDisplay(origSpacing, 4);
    prev.spacing_to_next_m = stepSpacing;
    if (prev.spacing_source === "segment_length") {
      prev.interpolated_spacing_m = stepSpacing;
    }
    insertedSpacings = Array.from({length: count}, () => stepSpacing);
    patches.push({
      path: `model.frame_stations.${idx}.spacing_to_next_m`,
      label: `框 ${prev.label} 等分间距`,
      oldValue: oldVal,
      newValue: roundDisplay(stepSpacing, 4),
      unit: "m",
      reason: `原区间 ${oldVal} m 等分为 ${count + 1} 段（机身总长不变）`,
      entityType: "frame",
      entityId: prev.id,
      entityLabel: `框 ${prev.label}`,
    });
  } else {
    if (typeof args.spacing_m !== "number" || !Number.isFinite(args.spacing_m) || args.spacing_m <= 0) {
      throw new Error("顺延模式必须指定严格大于 0 的有限数值 spacing_m。");
    }
    stepSpacing = args.spacing_m;
    deltaLengthM = count * stepSpacing;
    if (!nxt) {
      const tailVal = prev.spacing_to_next_m === 0 ? 0 : null;
      prev.spacing_to_next_m = stepSpacing;
      if (prev.spacing_source === "segment_length") {
        prev.interpolated_spacing_m = stepSpacing;
      }
      insertedSpacings = Array.from({length: count}, (_, k) => (k === count - 1 ? tailVal : stepSpacing));
    } else {
      insertedSpacings = Array.from({length: count}, () => stepSpacing);
    }
    patches.push({
      path: `model.frame_stations.${idx}.spacing_to_next_m`,
      label: `顺延单跨间距`,
      oldValue: origSpacing == null ? null : roundDisplay(origSpacing, 4),
      newValue: roundDisplay(stepSpacing, 4),
      unit: "m",
      reason: `机身总长增加 ${roundDisplay(deltaLengthM, 4)} m`,
      entityType: "frame",
      entityId: prev.id,
      entityLabel: `框 ${prev.label}`,
    });
  }

  const insertedLabels = buildInsertedLabels(prev.label, count, renumberPolicy);
  const newFrames = insertedLabels.map((label, k) => {
    let uid = nextUuid("frame");
    while (existingIds.has(uid)) uid = nextUuid("frame");
    existingIds.add(uid);

    const t = (k + 1) / (count + 1);
    const interpolate = sectionMode === "interpolate" && nxt !== null;
    const created = {
      ...makeRow("frame_stations", idx + k + 1),
      id: uid,
      label,
      order: 0,
      spacing_to_next_m: insertedSpacings[k],
      material_id: prev.material_id,
    };

    for (const key of INTERPOLATED_REQUIRED_KEYS) {
      const pv = prev[key];
      const nv = nxt?.[key];
      if (key === "perimeter_m" && pv == null && prev.perimeter_mode === "segment_equivalent") {
        created[key] = null;
        created.perimeter_mode = "segment_equivalent";
      } else if (interpolate && Number.isFinite(pv) && Number.isFinite(nv)) {
        created[key] = Number(pv) + t * (Number(nv) - Number(pv));
      } else if (pv !== undefined) {
        created[key] = structuredClone(pv);
      }
    }
    for (const key of INTERPOLATED_OPTIONAL_KEYS) {
      const pv = prev[key];
      const nv = nxt?.[key];
      if (interpolate && Number.isFinite(pv) && Number.isFinite(nv)) {
        created[key] = Number(pv) + t * (Number(nv) - Number(pv));
      } else if (pv !== undefined) {
        created[key] = structuredClone(pv);
      }
    }
    if (prev.spacing_source === "segment_length") {
      created.spacing_source = "segment_length";
      created.interpolated_spacing_m = insertedSpacings[k];
    }
    if (hasStationRole || prev.station_role != null) {
      created.station_role = "interpolated";
    }
    return created;
  });

  patches.unshift({
    path: `model.frame_stations.${idx + 1}.label`,
    label: `在框 ${prev.label} 后新增 ${count} 框`,
    oldValue: `${frames.length} 框`,
    newValue: `${frames.length + count} 框 (${insertedLabels.join(", ")})`,
    unit: "",
    reason: isSplit ? "等分间距并保留全部既有隔框标识" : "顺延延长机身并保留全部既有隔框标识",
    entityType: "frame",
    entityId: newFrames[0].id,
    entityLabel: `新增框 ${insertedLabels.join("/")}`,
  });

  const renumbered = [];
  if (renumberPolicy === "shift_following_numeric") {
    for (let i = idx + 1; i < frames.length; i++) {
      const f = frames[i];
      const oldLabel = String(f.label ?? f.id);
      const newLabel = shiftFrameLabel(oldLabel, count);
      if (newLabel !== oldLabel) {
        f.label = newLabel;
        renumbered.push({frame_id: f.id, old_label: oldLabel, new_label: newLabel, new_index: i + count});
      }
    }
  }

  // Collapse consecutive shifted frame labels into one concise customer-facing summary row.
  if (renumbered.length === 1) {
    const first = renumbered[0];
    patches.push({
      path: `model.frame_stations.${first.new_index}.label`,
      label: "顺延后续 1 框编号",
      oldValue: first.old_label,
      newValue: first.new_label,
      unit: "",
      reason: `原框引用保持不变（顺延 +${count}）`,
      entityType: "frame",
      entityId: first.frame_id,
      entityLabel: `框 ${first.new_label}`,
    });
  } else if (renumbered.length > 1) {
    const first = renumbered[0];
    const last = renumbered[renumbered.length - 1];
    patches.push({
      path: `model.frame_stations.${first.new_index}..${last.new_index}.label`,
      label: `顺延后续 ${renumbered.length} 框编号`,
      oldValue: `${first.old_label}–${last.old_label}`,
      newValue: `${first.new_label}–${last.new_label}`,
      unit: "",
      reason: `原框引用保持不变，整体顺延 +${count}（无字母尾缀）`,
      entityType: "frame",
      entityId: last.frame_id,
      entityLabel: `框 ${first.new_label}–${last.new_label}`,
    });
  }

  const origIndexById = new Map(frames.map((f, i) => [f.id, i]));
  const baseOrder = Number.isInteger(frames[0].order) ? frames[0].order : 1;
  const combined = [...frames.slice(0, idx + 1), ...newFrames, ...frames.slice(idx + 1)];
  combined.forEach((f, i) => {
    f.order = baseOrder + i;
  });
  nextModel.frame_stations = combined;

  const affectedSegmentIds = [];
  const affectedEntities = [
    {
      id: prev.id,
      type: "frame",
      label: `框 ${prev.label}`,
      path: `model.frame_stations.${idx}`,
      step: 1,
    },
    ...newFrames.map((f, k) => ({
      id: f.id,
      type: "frame",
      label: `框 ${f.label} (新)`,
      path: `model.frame_stations.${idx + 1 + k}`,
      step: 1,
    })),
  ];

  for (const [segIdx, seg] of (nextModel.segments ?? []).entries()) {
    const sIdx = origIndexById.get(seg.bounds?.start_frame_id);
    const eIdx = origIndexById.get(seg.bounds?.end_frame_id);
    if (sIdx == null || eIdx == null || !(sIdx <= idx && idx < eIdx)) continue;
    affectedSegmentIds.push(seg.id);
    affectedEntities.push({
      id: seg.id,
      type: "segment",
      label: seg.name || `舱段 ${segIdx + 1}`,
      path: `model.segments.${segIdx}`,
      step: 2,
    });
    for (const [strIdx, str] of (seg.stringers ?? []).entries()) {
      const sCount = Number.isInteger(str.count) ? str.count : 1;
      if (Number.isInteger(str.crossings)) {
        const oldCross = str.crossings;
        str.crossings = oldCross + sCount * count;
        patches.push({
          path: `model.segments.${segIdx}.stringers.${strIdx}.crossings`,
          label: `${str.name || "长桁"}跨框交叉数`,
          oldValue: oldCross,
          newValue: str.crossings,
          unit: "",
          reason: `跨过新增 ${count} 框（×${sCount} 根）`,
          entityType: "segment",
          entityId: seg.id,
          entityLabel: seg.name || `舱段 ${segIdx + 1}`,
        });
      }
      if (!isSplit && Number.isFinite(str.total_length_m)) {
        const oldLen = str.total_length_m;
        str.total_length_m = oldLen + sCount * deltaLengthM;
        patches.push({
          path: `model.segments.${segIdx}.stringers.${strIdx}.total_length_m`,
          label: `${str.name || "长桁"}有效总长`,
          oldValue: roundDisplay(oldLen, 4),
          newValue: roundDisplay(str.total_length_m, 4),
          unit: "m",
          reason: `机身顺延 +${roundDisplay(deltaLengthM, 4)} m`,
          entityType: "segment",
          entityId: seg.id,
          entityLabel: seg.name || `舱段 ${segIdx + 1}`,
        });
      }
    }
    if (!isSplit && ["opaque_given", "gross_given"].includes(seg.skin_area?.basis)) {
      const basisLabel = seg.skin_area.basis === "opaque_given" ? "给定蒙皮面积" : "给定毛蒙皮面积";
      warnings.push({
        severity: "warning",
        message: `舱段「${seg.name || seg.id}」使用${basisLabel}，插入隔框后请核对面积。`,
        path: `model.segments.${segIdx}.skin_area.value_m2`,
        step: 2,
      });
    }
  }

  nextModel.revision = (Number.isInteger(nextModel.revision) ? nextModel.revision : 1) + 1;

  return {
    model: nextModel,
    summary: {
      operation: "insert",
      mode: isSplit ? "split_interval" : "insert_spacing",
      after_frame_id: prev.id,
      after_frame_label: prev.label,
      inserted_frame_ids: newFrames.map((f) => f.id),
      inserted_labels: insertedLabels,
      renumbered,
      delta_length_m: deltaLengthM,
      affected_segment_ids: affectedSegmentIds,
    },
    patches,
    affectedEntities,
    warnings,
  };
}

/**
 * Apply dot-path patches immutably to a project snapshot and emit FieldDiff entries.
 * @param {object} project Source project snapshot (never mutated).
 * @param {Array<{path: string, value: unknown, label?: string, unit?: string, reason?: string}>} patchList
 * @returns {{project: object, patches: object[], affectedEntities: object[], mutatedModel: boolean, mutatedScenarios: boolean}}
 */
export function patchProjectFields(project, patchList = []) {
  if (!Array.isArray(patchList)) {
    throw new Error("补丁列表 patches 必须为数组。");
  }
  let staged = structuredClone(project ?? {});
  const patches = [];
  const entityMap = new Map();
  let mutatedModel = false;
  let mutatedScenarios = false;

  const mutatedSetIndices = new Set();
  let validateAllScenarioSets = false;

  // First pass: upfront allowlist & prototype-safety validation across the full batch before any write.
  const validatedPaths = patchList.map((entry) => {
    if (!entry || typeof entry !== "object") {
      throw new Error("补丁项必须为包含 path 与 value 的对象。");
    }
    return validatePatchPath(staged, entry.path);
  });

  for (let idx = 0; idx < patchList.length; idx += 1) {
    const entry = patchList[idx];
    const path = validatePatchPath(staged, validatedPaths[idx]);
    const oldValue = getPathValue(staged, path);
    const meta = formatFieldLabel(path);
    staged = putPathValue(staged, path, entry.value);
    if (path === "model" || path.startsWith("model.")) mutatedModel = true;
    if (path === "scenario_sets" || path.startsWith("scenario_sets.")) {
      mutatedScenarios = true;
      const scSetMatch = /^scenario_sets\.(\d+)(?:\.|$)/.exec(path);
      if (scSetMatch) {
        mutatedSetIndices.add(Number(scSetMatch[1]));
      } else {
        validateAllScenarioSets = true;
      }
    }

    let entityType = "field";
    let entityId = path;
    let entityLabel = meta.label;
    let step = 1;

    const segMatch = /^model\.segments\.(\d+)/.exec(path);
    const frameMatch = /^model\.frame_stations\.(\d+)/.exec(path);
    if (segMatch) {
      const segIdx = Number(segMatch[1]);
      const seg = staged.model?.segments?.[segIdx];
      entityType = "segment";
      entityId = seg?.id ?? `segment-${segIdx}`;
      entityLabel = seg?.name || `舱段 ${segIdx + 1}`;
      step = path.includes(".wall.") ? 3 : path.includes(".floor.") ? 4 : path.includes(".windows.") ? 5 : 2;
    } else if (frameMatch) {
      const fIdx = Number(frameMatch[1]);
      const frame = staged.model?.frame_stations?.[fIdx];
      entityType = "frame";
      entityId = frame?.id ?? `frame-${fIdx}`;
      entityLabel = `框 ${frame?.label ?? fIdx + 1}`;
      step = path.endsWith("spacing_to_next_m") ? 1 : 2;
    } else if (path.startsWith("model.thermal_defaults.")) {
      entityType = "field";
      entityId = "thermal_defaults";
      entityLabel = "全机默认壁面";
      step = 3;
    }

    if (!entityMap.has(entityId)) {
      entityMap.set(entityId, {id: entityId, type: entityType, label: entityLabel, path, step});
    }

    patches.push({
      path,
      label: entry.label || meta.label,
      oldValue: oldValue === undefined ? null : oldValue,
      newValue: entry.value,
      unit: entry.unit ?? meta.unit,
      reason: entry.reason ?? "",
      entityType,
      entityId,
      entityLabel,
    });
  }

  return {
    project: staged,
    patches,
    affectedEntities: [...entityMap.values()],
    mutatedModel,
    mutatedScenarios,
    mutatedSetIndices: validateAllScenarioSets ? [] : [...mutatedSetIndices],
    validateAllScenarioSets,
  };
}

/**
 * Recompute typical stringer effective length and frame crossings from owning segment span.
 * @param {object} model Aircraft model object (never mutated).
 * @param {{segment_id?: string}} [args] Optional segment UUID filter.
 * @returns {{model: object, updatedCount: number, patches: object[], affectedEntities: object[]}}
 */
export function recomputeSegmentStringers(model, args = {}) {
  const nextModel = structuredClone(model ?? {});
  const frames = nextModel.frame_stations ?? [];
  const indexById = new Map(frames.map((f, i) => [f.id, i]));
  const endpoints = new Set((nextModel.segments ?? []).map((s) => s.bounds?.end_frame_id));
  const patches = [];
  const affectedEntities = [];
  let updatedCount = 0;

  for (const [segIdx, seg] of (nextModel.segments ?? []).entries()) {
    if (args.segment_id && seg.id !== args.segment_id) continue;
    const a = indexById.get(seg.bounds?.start_frame_id);
    const b = indexById.get(seg.bounds?.end_frame_id);
    if (a == null || b == null || b <= a) continue;
    const span = frames.slice(a, b + 1);
    const owned = endpoints.has(seg.bounds?.start_frame_id) ? span.slice(1) : span;
    const spacings = span.slice(0, -1).map(effectiveSpacing);
    const spanLength = spacings.every((v) => Number.isFinite(v))
      ? spacings.reduce((acc, v) => acc + v, 0)
      : null;

    let segChanged = false;
    for (const [strIdx, str] of (seg.stringers ?? []).entries()) {
      if (!Number.isInteger(str.count) || str.count < 0) continue;
      const newCrossings = str.count * owned.length;
      if (str.crossings !== newCrossings) {
        patches.push({
          path: `model.segments.${segIdx}.stringers.${strIdx}.crossings`,
          label: `${str.name || "长桁"}跨框交叉数`,
          oldValue: str.crossings ?? null,
          newValue: newCrossings,
          unit: "",
          reason: `按 ${str.count} 根 × ${owned.length} 归属框重算`,
          entityType: "segment",
          entityId: seg.id,
          entityLabel: seg.name || `舱段 ${segIdx + 1}`,
        });
        str.crossings = newCrossings;
        segChanged = true;
        updatedCount += 1;
      }
      if (spanLength != null) {
        const newLength = roundDisplay(spanLength * str.count, 6);
        if (str.total_length_m !== newLength) {
          patches.push({
            path: `model.segments.${segIdx}.stringers.${strIdx}.total_length_m`,
            label: `${str.name || "长桁"}有效总长`,
            oldValue: str.total_length_m == null ? null : roundDisplay(str.total_length_m, 4),
            newValue: roundDisplay(newLength, 4),
            unit: "m",
            reason: `按舱段长 ${roundDisplay(spanLength, 4)} m × ${str.count} 根重算`,
            entityType: "segment",
            entityId: seg.id,
            entityLabel: seg.name || `舱段 ${segIdx + 1}`,
          });
          str.total_length_m = newLength;
          segChanged = true;
          updatedCount += 1;
        }
      }
    }
    if (segChanged) {
      affectedEntities.push({
        id: seg.id,
        type: "segment",
        label: seg.name || `舱段 ${segIdx + 1}`,
        path: `model.segments.${segIdx}`,
        step: 2,
      });
    }
  }

  return {model: nextModel, updatedCount, patches, affectedEntities};
}

/** Collect insulation compression warnings computed by resolveEditor() wall previews. */
function collectCompressionWarnings(localResolved) {
  const warnings = [];
  for (const [segIdx, seg] of (localResolved?.segments ?? []).entries()) {
    for (const part of ["rib", "net_skin"]) {
      const views = seg.sections?.[part] ?? [];
      const worst = views.reduce(
        (best, view) => ((view?.compression ?? 0) > (best?.compression ?? 0) ? view : best),
        null,
      );
      if (worst && worst.compression > 1e-9) {
        const partLabel = part === "rib" ? "肋片区域" : "净蒙皮区域";
        const nomMm = roundDisplay((worst.nominal ?? 0) * 1000, 1);
        const effMm = roundDisplay((worst.effective ?? 0) * 1000, 1);
        const compMm = roundDisplay(worst.compression * 1000, 1);
        const pct = roundDisplay((worst.ratio ?? 0) * 100, 1);
        warnings.push({
          severity: "warning",
          message: `壁板腔深压缩提醒：${seg.name || `舱段 ${segIdx + 1}`} ${partLabel}隔热层标称 ${nomMm} mm 被压缩至 ${effMm} mm（压缩量 ${compMm} mm，${pct}%）。`,
          path: `model.segments.${segIdx}.wall.${part}.clearance_m`,
          step: 3,
        });
      }
    }
  }
  return warnings;
}

/** Deduplicate affected entity capsules by (type, id). */
function mergeEntities(lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const item of list ?? []) {
      const key = `${item.type ?? "entity"}:${item.id ?? item.label}`;
      if (!seen.has(key)) seen.set(key, item);
    }
  }
  return [...seen.values()];
}

/** Deduplicate warnings by (severity, path, message). */
function mergeWarnings(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const w of list ?? []) {
      const item = typeof w === "string"
        ? {severity: /error|fail|阻断|负|冲突/i.test(w) ? "error" : "warning", message: w, path: "", step: 1}
        : {
          severity: w.severity ?? "warning",
          message: w.message ?? String(w.text ?? ""),
          path: w.path ?? "",
          step: w.step ?? 1,
        };
      if (!item.message) continue;
      const key = `${item.severity}|${item.path}|${item.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/** Execute one tool call against a mutable staged clone (caller guarantees clone safety). */
function executeToolInternal(toolName, args = {}, stagedProject, context = {}) {
  const domainId = context.domainId ?? null;
  if (domainId && domainId !== "thermal_cabin" && CABIN_ONLY_TOOLS.has(toolName)) {
    throw new Error(DOMAIN_UNSUPPORTED_MESSAGE);
  }
  switch (toolName) {
    case "workbench.get_context": {
      const m = stagedProject.model ?? {};
      const sets = stagedProject.scenario_sets ?? [];
      const allScenarios = sets.flatMap((s) => s.scenarios ?? []);
      return {
        output: {
          model_name: m.name || "未命名机型",
          revision: m.revision ?? 1,
          frame_count: (m.frame_stations ?? []).length,
          segment_count: (m.segments ?? []).length,
          scenario_count: allScenarios.length,
          active_case_id: context.activeCaseId ?? null,
          design_dirty: Boolean(context.designDirty),
          calc_stale: Boolean(context.calcStale),
          ...(args.include_frames ? {frames: (m.frame_stations ?? []).map((f) => ({id: f.id, label: f.label}))} : {}),
          ...(args.include_scenarios ? {scenarios: allScenarios.map((c) => ({id: c.id, label: c.label}))} : {}),
        },
        stagedProject,
        patches: [],
        affectedEntities: [],
        warnings: [],
        mutatedModel: false,
        mutatedScenarios: false,
      };
    }
    case "aircraft.insert_frames": {
      if (!isVNextEditableProject(stagedProject)) {
        throw new Error(VNEXT_REQUIRED_MESSAGE);
      }
      const res = insertFramesShiftRenumber(stagedProject.model, args);
      return {
        output: res.summary,
        stagedProject: {...stagedProject, model: res.model},
        patches: res.patches,
        affectedEntities: res.affectedEntities,
        warnings: res.warnings,
        mutatedModel: true,
        mutatedScenarios: false,
      };
    }
    case "aircraft.patch_fields": {
      const res = patchProjectFields(stagedProject, args.patches ?? []);
      return {
        output: {patches: res.patches},
        stagedProject: res.project,
        patches: res.patches,
        affectedEntities: res.affectedEntities,
        warnings: [],
        mutatedModel: res.mutatedModel,
        mutatedScenarios: res.mutatedScenarios,
        mutatedSetIndices: res.mutatedSetIndices,
        validateAllScenarioSets: res.validateAllScenarioSets,
      };
    }
    case "aircraft.recompute_stringers": {
      if (!isVNextEditableProject(stagedProject)) {
        throw new Error(VNEXT_REQUIRED_MESSAGE);
      }
      const res = recomputeSegmentStringers(stagedProject.model, args);
      return {
        output: {updated_count: res.updatedCount, patches: res.patches},
        stagedProject: {...stagedProject, model: res.model},
        patches: res.patches,
        affectedEntities: res.affectedEntities,
        warnings: [],
        mutatedModel: res.updatedCount > 0,
        mutatedScenarios: false,
      };
    }
    case "scenarios.upsert_or_generate": {
      const next = structuredClone(stagedProject);
      next.scenario_sets = Array.isArray(next.scenario_sets) ? next.scenario_sets : [];
      const requestedSetId = args.scenario_set_id || context.activeScenarioSetId || null;
      let targetSet = requestedSetId
        ? next.scenario_sets.find((s) => s.id === requestedSetId)
        : next.scenario_sets[0];
      if (requestedSetId && !targetSet) {
        throw new Error(`未找到目标工况包：${String(requestedSetId)}`);
      }
      if (!targetSet) {
        targetSet = makeRow("scenario_sets", 0);
        next.scenario_sets.push(targetSet);
      }
      targetSet.scenarios = Array.isArray(targetSet.scenarios) ? targetSet.scenarios : [];

      const incoming = Array.isArray(args.scenarios)
        ? args.scenarios
        : args.scenario
          ? [args.scenario]
          : [];
      const upsertedIds = [];
      const derivedPoints = [];
      const patches = [];
      const affectedEntities = [];
      const warnings = [];
      const setIdx = next.scenario_sets.indexOf(targetSet);

      for (const rawItem of incoming) {
        const existingIdx = rawItem?.id
          ? targetSet.scenarios.findIndex((c) => c.id === rawItem.id)
          : targetSet.scenarios.findIndex((c) => c.label && (c.label === rawItem?.label || c.label === rawItem?.name));
        const prevRow = existingIdx >= 0 ? targetSet.scenarios[existingIdx] : null;
        const id = prevRow
          ? prevRow.id
          : rawItem?.id || nextUuid("case");
        const label = rawItem?.label || rawItem?.name || prevRow?.label || `工况 ${targetSet.scenarios.length + 1}`;
        const row = buildPersistedScenarioRow(prevRow, rawItem ?? {}, {id, label});

        if (existingIdx >= 0) targetSet.scenarios[existingIdx] = row;
        else targetSet.scenarios.push(row);

        const caseIdx = existingIdx >= 0 ? existingIdx : targetSet.scenarios.length - 1;
        const entryErrors = validateScenarioEntry(row, setIdx, caseIdx);
        warnings.push(...entryErrors);

        let preview = null;
        try {
          preview = resolveOperatingPoint(toPhysicsInput(row));
        } catch {
          preview = null;
        }

        upsertedIds.push(id);
        derivedPoints.push(preview ? {...preview, id, label} : {id, label, invalid: true});
        affectedEntities.push({
          id,
          type: "scenario",
          label,
          path: `scenario_sets.${setIdx}.scenarios.${caseIdx}`,
          step: 6,
        });

        const oldSummary = prevRow
          ? `${prevRow.altitude_m ?? "—"} m / ${prevRow.mode === "ground" ? "地面" : `Ma ${prevRow.mach ?? "—"}`}`
          : "无";
        const newSummary = preview
          ? (preview.mode === "ground"
            ? `${preview.altitude_m} m / 地面`
            : `${preview.altitude_m} m / Ma ${roundDisplay(preview.mach, 4)} / f=${roundDisplay(preview.recovery_factor_effective, 4)}`)
          : `${row.altitude_m ?? "—"} m / f=${row.recovery_factor ?? "—"}`;
        const reason = preview
          ? `预览：T_env ${roundDisplay(preview.ambient_c, 2)}°C，T_skin ${roundDisplay(preview.skin_c, 2)}°C，q_s ${roundDisplay(preview.solar_irradiance_w_m2, 1)} W/m²（仅保存原始输入，不影响机体模型）`
          : "输入参数校验未通过，请检查告警信息。";

        patches.push({
          path: `scenario_sets.${setIdx}.scenarios.${caseIdx}`,
          label: prevRow ? `更新工况「${label}」` : `新增工况「${label}」`,
          oldValue: oldSummary,
          newValue: newSummary,
          unit: "",
          reason,
          entityType: "scenario",
          entityId: id,
          entityLabel: label,
        });
      }

      return {
        output: {upserted_ids: upsertedIds, derived_points: derivedPoints},
        stagedProject: next,
        patches,
        affectedEntities,
        warnings,
        mutatedModel: false,
        mutatedScenarios: incoming.length > 0,
        mutatedSetIndices: incoming.length > 0 ? [setIdx] : [],
        derivedPoints,
      };
    }
    case "workbench.save_and_calculate": {
      const m = stagedProject.model ?? {};
      const currentRev = Number.isInteger(m.revision) ? m.revision : 1;
      const targetRev = context.designDirty ? currentRev + 1 : currentRev;
      const scenariosCount = (stagedProject.scenario_sets ?? []).reduce(
        (acc, pack) => acc + (pack.scenarios?.length ?? 0),
        0,
      );
      return {
        output: {postCommitAction: "save_and_calculate"},
        stagedProject,
        postCommitAction: "save_and_calculate",
        patches: [
          {
            path: "model.revision",
            label: context.designDirty ? "保存机体修订并重算全包线" : "重算全包线",
            oldValue: `v${currentRev}`,
            newValue: `v${targetRev}（${scenariosCount} 工况）`,
            unit: "",
            reason: args.reason || "确认后自动保存新修订并触发计算",
            entityType: "orchestration",
            entityId: m.id || "workbench",
            entityLabel: `${m.name || "当前机型"} v${targetRev}`,
          },
        ],
        affectedEntities: [
          {
            id: m.id || "workbench",
            type: "field",
            label: `${m.name || "当前机型"} v${targetRev}`,
            path: "model.revision",
            step: 1,
          },
        ],
        warnings: [],
        mutatedModel: false,
        mutatedScenarios: false,
      };
    }
    case "workbench.focus_entity": {
      const focused = {
        id: args.entity_id ?? args.path ?? "target",
        type: args.entity_type ?? "field",
        label: args.label ?? args.entity_id ?? args.path ?? "目标实体",
        path: args.path ?? "",
        step: args.step ?? 1,
      };
      return {
        output: {focused},
        stagedProject,
        focusTarget: focused,
        patches: [],
        affectedEntities: [focused],
        warnings: [],
        mutatedModel: false,
        mutatedScenarios: false,
      };
    }
    default:
      throw new Error(`未登记的 Workbench 工具：${String(toolName)}`);
  }
}

/**
 * Dry-run a list of tool calls against a deep-cloned project snapshot and classify gate status.
 * Guarantees zero in-place mutation of snapshot.project.
 * @param {Array<{name: string, args?: object}>} toolCalls Planned atomic tool invocations.
 * @param {object} snapshot Current workbench snapshot ({project, resolved, current, activeCaseId, designDirty, calcStale}).
 * @param {{intentLabel?: string, source?: string, resolveRemote?: Function}} [options]
 * @returns {Promise<object>} Standard ChangePlan ready for ChangePlanCard review.
 */
export async function dryRunToolCalls(toolCalls, snapshot = {}, options = {}) {
  const sourceProject = snapshot.project ?? {model: {frame_stations: [], segments: [], zones: [], materials: [], thermal_defaults: {}}, scenario_sets: []};
  let stagedProject = structuredClone(sourceProject);
  const normalizedCalls = (Array.isArray(toolCalls) ? toolCalls : []).map((call) => ({
    name: call.name,
    args: structuredClone(call.args ?? {}),
  }));

  const patchBuckets = [];
  const entityBuckets = [];
  const warningBuckets = [];
  const derivedPoints = [];
  const mutatedSetIndices = new Set();
  let validateAllScenarioSets = false;
  let mutatedModel = false;
  let mutatedScenarios = false;
  let postCommitAction = null;
  let focusTarget = null;
  let toolFailed = false;

  const baseTxId = options.baseTxId ?? snapshot.baseTxId ?? null;
  const sessionKey = options.sessionKey ?? snapshot.sessionKey ?? null;
  const activeScenarioSetId = options.activeScenarioSetId ?? snapshot.activeScenarioSetId ?? null;
  const domainId = options.domainId ?? snapshot.domainId ?? null;
  const schemaVersion = options.schemaVersion ?? snapshot.schemaVersion ?? null;
  const execContext = {
    ...snapshot,
    baseTxId,
    sessionKey,
    activeScenarioSetId,
    domainId,
    schemaVersion,
  };

  for (const call of normalizedCalls) {
    try {
      const res = executeToolInternal(call.name, call.args, stagedProject, execContext);
      stagedProject = res.stagedProject;
      patchBuckets.push(res.patches);
      entityBuckets.push(res.affectedEntities);
      warningBuckets.push(res.warnings);
      if (Array.isArray(res.derivedPoints)) derivedPoints.push(...res.derivedPoints);
      if (res.mutatedModel) mutatedModel = true;
      if (res.mutatedScenarios) mutatedScenarios = true;
      if (res.validateAllScenarioSets) validateAllScenarioSets = true;
      if (Array.isArray(res.mutatedSetIndices)) {
        for (const idx of res.mutatedSetIndices) mutatedSetIndices.add(idx);
      }
      if (res.postCommitAction) postCommitAction = res.postCommitAction;
      if (res.focusTarget) focusTarget = res.focusTarget;
    } catch (error) {
      toolFailed = true;
      warningBuckets.push([
        {
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
          path: "",
          step: 1,
        },
      ]);
      break;
    }
  }

  // Always validate mutated scenario sets even when mutatedModel === false (P1-10 / R2-12).
  if (mutatedScenarios && !toolFailed) {
    const scenarioDiagnostics = validateMutatedScenarios(
      stagedProject,
      validateAllScenarioSets ? [] : [...mutatedSetIndices],
    );
    warningBuckets.push(scenarioDiagnostics);
  }

  let localResolved = null;
  if (mutatedModel && !toolFailed) {
    if (!isVNextEditableProject(stagedProject)) {
      toolFailed = true;
      warningBuckets.push([
        {
          severity: "error",
          message: VNEXT_REQUIRED_MESSAGE,
          path: "model",
          step: 1,
        },
      ]);
    } else {
      try {
        // Capture pre-existing baseline advisory warnings so untouched baseline traits
        // (e.g. legacy interpolated spacing or existing baseline compression) do not pollute new plans.
        const baselineResolved = isVNextEditableProject(sourceProject) ? resolveEditor(sourceProject) : null;
        const baselineWarnMessages = new Set([
          ...((baselineResolved?.diagnostics ?? []).filter((d) => d.severity === "warning").map((d) => d.message)),
          ...((snapshot.resolved?.diagnostics ?? []).filter((d) => d.severity === "warning").map((d) => d.message)),
          ...(baselineResolved ? collectCompressionWarnings(baselineResolved).map((w) => w.message) : []),
        ]);
        const keepDiagnostic = (item) =>
          item.severity === "error" || !baselineWarnMessages.has(item.message);

        localResolved = resolveEditor(stagedProject);
        const diagnostics = localResolved.diagnostics ?? [];
        warningBuckets.push(
          diagnostics
            .map((d) => ({
              severity: d.severity === "warning" ? "warning" : "error",
              message: d.message,
              path: d.path,
              step: d.step,
            }))
            .filter(keepDiagnostic),
        );
        warningBuckets.push(collectCompressionWarnings(localResolved).filter(keepDiagnostic));

        if (typeof options.resolveRemote === "function") {
          try {
            const [remote, baselineRemote] = await Promise.all([
              options.resolveRemote(structuredClone(stagedProject)),
              options.resolveRemote(structuredClone(sourceProject)).catch(() => null),
            ]);
            if (Array.isArray(baselineRemote?.diagnostics)) {
              for (const d of baselineRemote.diagnostics) {
                if (d.severity === "warning" && d.message) baselineWarnMessages.add(d.message);
              }
            }
            if (Array.isArray(remote?.diagnostics)) {
              warningBuckets.push(
                remote.diagnostics
                  .map((d) => ({
                    severity: d.severity === "warning" ? "warning" : "error",
                    message: d.message,
                    path: d.path,
                    step: d.step,
                  }))
                  .filter(keepDiagnostic),
              );
            }
          } catch (error) {
            warningBuckets.push([
              {
                severity: "warning",
                message: `远端校验未完成：${error instanceof Error ? error.message : String(error)}`,
                path: "",
                step: 1,
              },
            ]);
          }
        }
      } catch (error) {
        toolFailed = true;
        warningBuckets.push([
          {
            severity: "error",
            message: `机体模型结构校验失败：${error instanceof Error ? error.message : String(error)}`,
            path: "model",
            step: 1,
          },
        ]);
      }
    }
  }

  const warnings = mergeWarnings(warningBuckets);
  const hasError = toolFailed || warnings.some((w) => w.severity === "error");
  const hasWarn = !hasError && warnings.some((w) => w.severity === "warning");
  const gateStatus = hasError ? "hard_fail" : hasWarn ? "soft_warn" : "pass";

  return {
    planId: nextUuid("plan"),
    intentLabel: options.intentLabel || normalizedCalls.map((c) => c.name).join(" + ") || "修改预览",
    source: options.source || "offline_planner",
    gateStatus,
    affectedEntities: mergeEntities(entityBuckets),
    patches: patchBuckets.flat(),
    warnings,
    derivedPoints,
    toolCalls: normalizedCalls,
    stagedProject,
    localResolved,
    postCommitAction,
    focusTarget,
    mutatedModel,
    mutatedScenarios,
    baseTxId,
    sessionKey,
    targetScenarioSetId: activeScenarioSetId,
    domainId,
    schemaVersion,
    staleNotice: options.staleNotice ?? null,
    state: "pending",
    appliedTxId: null,
  };
}

/**
 * Execute ChangePlan apply workflow with freshness verification, atomic project commit,
 * and awaited `save_and_calculate` gating so failed saves/validations never mark a plan applied.
 * @param {object} plan
 * @param {{
 *   baseTxId?: string | null,
 *   sessionKey?: string | null,
 *   busy?: boolean,
 *   planning?: boolean,
 *   nextTxId?: () => string,
 *   onRefreshStale?: (plan: object) => Promise<void> | void,
 *   onCommitProject?: (stagedProject: object, meta: object) => ({ok?: boolean, stale?: boolean, message?: string} | void),
 *   onSaveAndCalculate?: (stagedProject: object, meta: object) => Promise<{ok?: boolean, stale?: boolean, reason?: string, message?: string} | boolean | void> | ({ok?: boolean, stale?: boolean, reason?: string, message?: string} | boolean | void),
 *   onUpdatePlanState?: (planId: string, patch: object) => void,
 *   onSetPlanning?: (flag: boolean) => void,
 * }} [deps]
 * @returns {Promise<{ok: boolean, status: "blocked"|"stale"|"commit_failed"|"save_failed"|"applied", txId?: string | null, reason?: string}>}
 */
export async function executeAgentPlanApply(plan, deps = {}) {
  const {
    baseTxId = null,
    sessionKey = null,
    busy = false,
    planning = false,
    nextTxId: makeTxId = () => nextUuid("tx"),
    isTxCommitted = null,
    isCurrentTx = null,
    onRefreshStale,
    onCommitProject,
    onSaveAndCalculate,
    onUpdatePlanState,
    onSetPlanning,
  } = deps;

  if (!plan || plan.gateStatus === "hard_fail" || busy || planning) {
    return {ok: false, status: "blocked"};
  }

  const mutatesData = Boolean(plan.mutatedModel || plan.mutatedScenarios);
  const alreadyCommitted = Boolean(plan.changesCommitted && mutatesData);

  if (alreadyCommitted) {
    // Compound plan whose mutations were already committed once: NEVER re-run onCommitProject
    // while that transaction is still at the top of the stack; if the user undid it globally
    // or made newer manual edits on top of it, clear changesCommitted and refresh preview instead
    // of silently saving a superseded draft (P1-10).
    if ((plan.sessionKey ?? null) !== (sessionKey ?? null)) {
      const reason = "当前会话已切换，原修改草稿不可在此重试保存并计算。";
      onUpdatePlanState?.(plan.planId, {
        state: "pending",
        applyError: reason,
        staleNotice: null,
      });
      return {ok: false, status: "stale", reason};
    }
    if (plan.appliedTxId && typeof isTxCommitted === "function" && !isTxCommitted(plan.appliedTxId)) {
      const reason = "原草稿变更已被撤销，已基于当前最新状态重新生成预览，请再次确认。";
      onUpdatePlanState?.(plan.planId, {
        state: "pending",
        changesCommitted: false,
        appliedTxId: null,
        applyError: null,
        staleNotice: reason,
      });
      await onRefreshStale?.({...plan, changesCommitted: false, appliedTxId: null});
      return {ok: false, status: "stale", reason};
    }
    if (plan.appliedTxId && typeof isCurrentTx === "function" && !isCurrentTx(plan.appliedTxId)) {
      const reason = "原草稿提交后工程已有新的手工修改，已基于当前最新状态重新生成预览，请再次确认。";
      onUpdatePlanState?.(plan.planId, {
        state: "pending",
        changesCommitted: false,
        appliedTxId: null,
        applyError: null,
        staleNotice: reason,
      });
      await onRefreshStale?.({...plan, changesCommitted: false, appliedTxId: null});
      return {ok: false, status: "stale", reason};
    }
  } else {
    const isStale = (plan.baseTxId ?? null) !== (baseTxId ?? null)
      || (plan.sessionKey ?? null) !== (sessionKey ?? null);
    if (isStale) {
      await onRefreshStale?.(plan);
      return {ok: false, status: "stale"};
    }
  }

  const txId = alreadyCommitted ? (plan.appliedTxId ?? null) : (mutatesData ? makeTxId() : null);
  let committedNow = alreadyCommitted;
  if (mutatesData && !alreadyCommitted) {
    const commitRes = onCommitProject?.(plan.stagedProject, {
      txId,
      source: "agent",
      label: plan.intentLabel,
      plan,
      baseTxId: plan.baseTxId ?? null,
      sessionKey: plan.sessionKey ?? null,
    });
    if (commitRes && commitRes.ok === false) {
      if (commitRes.stale) {
        await onRefreshStale?.(plan);
        return {ok: false, status: "stale", reason: commitRes.message};
      }
      const reason = commitRes.message || "应用修改失败，当前工程未被修改。";
      onUpdatePlanState?.(plan.planId, {
        state: "pending",
        changesCommitted: false,
        applyError: reason,
        staleNotice: null,
      });
      return {ok: false, status: "commit_failed", reason};
    }
    committedNow = true;
  }

  if (plan.postCommitAction === "save_and_calculate") {
    onSetPlanning?.(true);
    let saveRes;
    try {
      saveRes = await onSaveAndCalculate?.(alreadyCommitted ? null : plan.stagedProject, {
        txId: committedNow ? txId : null,
        changesCommitted: committedNow,
        plan,
        baseTxId: plan.baseTxId ?? null,
        sessionKey: plan.sessionKey ?? null,
      });
    } catch (cause) {
      saveRes = {
        ok: false,
        reason: cause instanceof Error ? cause.message : String(cause),
      };
    } finally {
      onSetPlanning?.(false);
    }

    if (saveRes === false || saveRes?.ok === false) {
      if (saveRes?.stale && !committedNow) {
        await onRefreshStale?.(plan);
        return {ok: false, status: "stale", reason: saveRes.reason || saveRes.message};
      }
      const reason = saveRes?.reason || saveRes?.message || "保存并计算未完成，请检查校验错误后重试。";
      onUpdatePlanState?.(plan.planId, {
        state: "pending",
        changesCommitted: committedNow,
        appliedTxId: committedNow ? txId : null,
        applyError: reason,
        staleNotice: null,
      });
      return {ok: false, status: "save_failed", txId: committedNow ? txId : null, reason};
    }
  }

  onUpdatePlanState?.(plan.planId, {
    state: "applied",
    changesCommitted: committedNow,
    appliedTxId: committedNow ? txId : null,
    staleNotice: null,
    applyError: null,
    undoHint: "",
  });
  return {ok: true, status: "applied", txId: committedNow ? txId : null};
}

/**
 * Create the unified Workbench Tool Bus registry instance.
 * @returns {{
 *   schemas: readonly object[],
 *   listTools: () => readonly object[],
 *   getTool: (name: string) => object | null,
 *   executeTool: (name: string, args: object, context?: object) => object,
 *   dryRunToolCalls: typeof dryRunToolCalls,
 * }}
 */
export function createWorkbenchToolBus() {
  const schemaByName = new Map(WORKBENCH_TOOL_SCHEMAS.map((tool) => [tool.name, tool]));
  return {
    schemas: WORKBENCH_TOOL_SCHEMAS,
    listTools() {
      return WORKBENCH_TOOL_SCHEMAS;
    },
    getTool(name) {
      return schemaByName.get(name) ?? null;
    },
    executeTool(name, args = {}, context = {}) {
      const staged = structuredClone(context.project ?? {model: {}, scenario_sets: []});
      return executeToolInternal(name, args, staged, context);
    },
    dryRunToolCalls,
  };
}
