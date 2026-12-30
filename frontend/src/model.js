/** Shared view metadata and typed paths for the scenario workspace. */
import {formatDiagnosticSummary} from "./workflow/values.js";

export const METHODS = {
  overview: {label: "批次总览", title: "稳态热载荷", summary: "当前工况、舱段结果和批次报告"},
  environment: {label: "工况与蒙皮", title: "外界条件与蒙皮温度", summary: "可输入已知蒙皮温度，或按当前工况求解。", sections: ["environment"]},
  wall: {label: "外壁与框桁", title: "外壁、夹层与框桁", summary: "舱壁由外向内分层，框桁按肋片计入热桥。", sections: ["wall"]},
  glazing: {label: "透明面与太阳", title: "透明面与太阳辐射", summary: "本工况的太阳投影可覆盖窗组默认值。", sections: ["glazing", "solar"]},
  floor: {label: "隔舱壁", title: "隔舱壁", summary: "与蒙皮连接的隔板传热；地板已取消。", sections: ["partition"]},
  radiation: {label: "舱内长波辐射", title: "舱内表面长波辐射", summary: "由接收壁的热平衡求舱内辐射增量。", sections: ["radiation"]},
  internal: {label: "人员与设备", title: "人员、设备和其他热源", summary: "基准参数可按当前工况和舱段覆盖。", sections: ["internal"]},
  project: {label: "工程与来源", title: "工程、舱段与来源", summary: "按工况版本管理飞机参数、来源与辐照数据。"},
};
export const SECTION_NAMES = {
  environment: "外界与蒙皮", wall: "外壁与框桁", glazing: "透明面导热", partition: "隔舱壁",
  floor: "地板", radiation: "舱内长波辐射", solar: "太阳辐射", internal: "人员和设备", total: "舱段热平衡",
};
export const OPTIONS = {
  ground: "地面", flight: "飞行", solid: "固体材料", gap: "静止气隙",
  conductive: "纯导热（另计辐射）", correlation: "教材自然对流关系", fixed: "已知导热与对流系数",
  vertical: "垂直", horizontal_hot_below: "水平，热面在下", horizontal_hot_above: "水平，热面在上",
  msl: "海拔 MSL", agl: "离地 AGL",
};
export const STORAGE_KEY = "temperature-load-project-v1";

/**
 * Send a JSON API request and preserve node and field diagnostics across the HTTP boundary.
 * @param {string} path
 * @param {object} [body]
 * @param {boolean} [download]
 * @param {AbortSignal} [signal]
 * @returns {Promise<object|Blob>}
 */
export async function request(path, body, download = false, signal, methodOverride) {
  const method = methodOverride || (body === undefined ? "GET" : "POST");
  const init = body === undefined
    ? {method, signal}
    : {method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(body), signal};
  const response = await fetch(path, init);
  if (!response.ok) {
    const payload = response.headers.get("content-type")?.includes("json")
      ? await response.json() : {error: await response.text()};
    const message = (typeof payload.error === "string" && payload.error.trim())
      || formatDiagnosticSummary(payload.errors)
      || formatDiagnosticSummary(payload.diagnostics)
      || ("HTTP " + response.status);
    const error = new Error(message);
    Object.assign(error, {status: response.status, nodeId: payload.node_id, errors: payload.errors,
      scenarioId: payload.scenario_id, port: payload.port});
    throw error;
  }
  return download ? response.blob() : response.json();
}

/** Download a file produced by the current input snapshot. */
export function saveFile(contents, name) {
  const data = contents instanceof Blob ? contents : new Blob([contents], {type: "application/json"});
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Make material and radiation inputs independent per version, including legacy projects. */
export function materialize(incoming) {
  const value = structuredClone(incoming);
  for (const version of value.scenario_sets) {
    version.aircraft ??= structuredClone(value.aircraft);
    version.solar_profiles ??= structuredClone(value.solar_profiles || []);
  }
  return value;
}

/**
 * Create an independently reloadable project for one scenario version.
 * @param {object} project The open project.
 * @param {string} id The selected version identifier.
 * @returns {object} A project containing the selected version and its effective inputs.
 */
export function versionProject(project, id) {
  const version = project.scenario_sets.find((item) => item.id === id);
  const {aircraft, solar_profiles, ...conditions} = version;
  return {
    ...project,
    aircraft: aircraft ?? project.aircraft,
    solar_profiles: solar_profiles ?? project.solar_profiles ?? [],
    scenario_sets: [conditions],
  };
}

/** Read a scalar or group at a schema path. */
export function locate(project, path) {
  return path.reduce((value, name) => value && Object.hasOwn(value, name) ? value[name] : undefined, project);
}

/** Apply one edit or optional deletion without changing other version objects. */
export function update(project, path, value) {
  const next = structuredClone(project);
  let owner = next;
  for (const part of path.slice(0, -1)) {
    if (!Object.hasOwn(owner, part)) {
      Object.defineProperty(owner, part, {value: {}, writable: true, enumerable: true, configurable: true});
    }
    owner = owner[part];
  }
  const key = path.at(-1);
  if (value === undefined && !Array.isArray(owner)) delete owner[key];
  else Object.defineProperty(owner, key, {value, writable: true, enumerable: true, configurable: true});
  return next;
}

/** Resolve the project's local JSON Schema definitions. */
export function specFor(schema, spec) {
  return spec.$ref ? schema.$defs[spec.$ref.split("/").at(-1)] : spec;
}

/** Create a new UI entry with the required shape and documented defaults. */
export function blank(schema, raw) {
  const spec = specFor(schema, raw);
  if (spec.type === "object") {
    return Object.fromEntries((spec.required || []).map((field) => [field, blank(schema, spec.properties[field])]));
  }
  if (spec.type === "array") {
    return Array.from({length: spec.minItems || 0}, () => blank(schema, spec.items));
  }
  return spec.default ?? "";
}

/** Use fixed precision for load tables and keep the sign of nonzero values. */
export function numeric(value, digits = 3) {
  return Number.isFinite(value) ? value.toFixed(digits).replace(/^-0(\.0+)$/, "0$1") : "—";
}

/** Retain small values in the solver trace, including negligible residuals. */
export function traceNumber(value) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(8))) : "—";
}
