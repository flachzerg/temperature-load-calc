/** The nine required legacy fields shared by the input editor and the interchange file. */
export const scenarioFields = ["id", "label", "mode", "weather", "altitude_m", "ambient_c", "cabin_c", "mach", "cold"];
/** Optional vNext physics fields exported whenever any scenario defines them. */
export const extendedScenarioFields = [
  "ambient_mode",
  "isa_delta_c",
  "speed_mode",
  "speed_value",
  "recovery_factor_mode",
  "recovery_factor",
  "skin_mode",
  "skin_c",
  "solar_mode",
  "solar_irradiance_w_m2",
  "cabin_temp_overrides_json",
  "zone_temperatures_json",
  "ground_wind_speed_m_s",
  "cabin_pressure_pa",
  "ambient_is_skin",
];
export const allScenarioCsvFields = [...scenarioFields, ...extendedScenarioFields];
const EXTENDED_FIELD_SET = new Set(extendedScenarioFields);
const VALID_AMBIENT_MODES = new Set(["specified", "isa_offset"]);
const VALID_SPEED_MODES = new Set(["mach", "tas_ms", "tas_m_s", "tas_kmh", "tas_km_h", "tas_kt"]);
const VALID_RF_MODES = new Set(["handoff_table", "handoff_poly", "fixed"]);
const VALID_SKIN_MODES = new Set(["recovery", "ambient", "specified"]);
const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export const ranges = {
  altitude_m: [-500, 15000, "海拔"], ambient_c: [-100, 100, "环境温度"],
  cabin_c: [-40, 60, "舱温"], mach: [0, 2, "飞行马赫数"],
};

/** Generate the same descriptive label used by the reference scenarios. @param {object} row */
export function scenarioLabel(row) {
  return (row.mode === "ground" ? "地面 " : "空中 ") + row.weather + " | " + row.altitude_m + " m";
}

/** Regenerate only a recognized automatic label, never a custom description. @param {object} row @param {object} patch */
export function editScenario(row, patch) {
  const next = {...row, ...patch, id: row.id};
  if (next.mode === "ground") next.mach = null;
  else if (row.mode === "ground") next.mach = patch.mach ?? 0;
  const canonical = text => text.replace(/\s*[\u00b7|]\s*/g, "|").trim();
  if (!row.label || canonical(row.label) === canonical(scenarioLabel(row))) next.label = scenarioLabel(next);
  return next;
}

/** Parse finite decimal input without the empty-string-to-zero coercion. @param {string} field @param {string|number} value */
export function scenarioNumber(field, value) {
  const [min, max, name] = ranges[field];
  const raw = String(value).trim();
  const number = Number(raw);
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(number) || number < min || number > max) {
    throw new RangeError(name + "（" + field + "）须为 " + min + " 至 " + max + " 的有限数值，收到 “" + raw + "”");
  }
  return number;
}

/** Read quoted records, preserving literal CR/LF and doubled quotes inside fields. @param {string} source */
function records(source) {
  const text = source.replace(/^\uFEFF/, "");
  const rows = [];
  let i = 0;
  while (i < text.length) {
    const row = [];
    const prefix = "CSV 第 " + (rows.length + 1) + " 条记录";
    while (true) {
      let field = "";
      if (text[i] === '"') {
        i++;
        while (true) {
          const end = text.indexOf('"', i);
          if (end < 0) throw new SyntaxError(prefix + "的双引号未闭合");
          field += text.slice(i, end);
          i = end + 1;
          if (text[i] !== '"') break;
          field += '"';
          i++;
        }
        if (i < text.length && !",\r\n".includes(text[i])) throw new SyntaxError(prefix + "的闭合引号后有多余字符");
      } else {
        const start = i;
        while (i < text.length && !",\r\n".includes(text[i])) {
          if (text[i] === '"') throw new SyntaxError(prefix + "含未转义的双引号");
          i++;
        }
        field = text.slice(start, i);
      }
      row.push(field);
      if (text[i] !== ",") break;
      i++;
    }
    if (text[i] === "\r" && text[++i] !== "\n") throw new SyntaxError(prefix + "的换行符应为 CRLF 或 LF");
    if (text[i] === "\n") i++;
    rows.push(row);
  }
  return rows;
}

/** Parse an optional finite numeric CSV field without coercing empty string to 0. */
function parseOptionalNumber(raw, {min = -Infinity, max = Infinity, name, prefix}) {
  const text = String(raw).trim();
  const num = Number(text);
  if (!DECIMAL_RE.test(text) || !Number.isFinite(num) || num < min || num > max) {
    throw new RangeError(prefix + name + "须为有限数值（收到 “" + text + "”）");
  }
  return num;
}

/** Return a complete validated replacement, without mutating existing inputs.
 * Backward compatible with legacy 9-column CSV files and extended vNext columns.
 * @param {string} source */
export function parseScenarioCsv(source) {
  const [header, ...data] = records(source);
  const hasBaseHeader = header
    && header.length >= scenarioFields.length
    && scenarioFields.every((key, i) => header[i] === key);
  if (!hasBaseHeader) {
    throw new SyntaxError("工况 CSV 表头须依次为 " + scenarioFields.join(","));
  }
  const extraHeaders = header.slice(scenarioFields.length);
  const seenExtras = new Set();
  for (const key of extraHeaders) {
    if (!EXTENDED_FIELD_SET.has(key) || seenExtras.has(key)) {
      throw new SyntaxError("工况 CSV 含不支持或重复的扩展列 “" + key + "”");
    }
    seenExtras.add(key);
  }
  if (!data.length) throw new RangeError("工况 CSV 至少需要一条工况");
  const ids = new Set();
  return data.map((cells, index) => {
    const prefix = "CSV 第 " + (index + 2) + " 条记录，";
    if (cells.length !== header.length) {
      throw new SyntaxError(prefix + "应有 " + header.length + " 列，实际 " + cells.length + " 列");
    }
    const row = Object.fromEntries(scenarioFields.map((key, i) => [key, cells[i]]));
    const extras = Object.fromEntries(extraHeaders.map((key, i) => [key, cells[scenarioFields.length + i]]));
    if (!row.id.trim()) throw new RangeError(prefix + "工况 ID 不能为空");
    if (ids.has(row.id)) throw new RangeError(prefix + "工况 ID 重复 “" + row.id + "”");
    ids.add(row.id);
    if (!["ground", "flight"].includes(row.mode)) throw new RangeError(prefix + "模式须为 ground 或 flight");
    const ambientModeRaw = extras.ambient_mode?.trim() || "";
    const speedModeRaw = extras.speed_mode?.trim() || "";
    const speedValueRaw = extras.speed_value?.trim() || "";
    const hasExplicitTasSpeed = Boolean(speedModeRaw && VALID_SPEED_MODES.has(speedModeRaw) && speedValueRaw !== "");
    if (!row.weather.trim()) {
      if (ambientModeRaw === "isa_offset") {
        const rawDelta = extras.isa_delta_c?.trim() || "";
        const deltaNum = rawDelta !== "" && DECIMAL_RE.test(rawDelta) ? Number(rawDelta) : 0;
        row.weather = deltaNum === 0 ? "ISA" : `ISA${deltaNum > 0 ? "+" : ""}${deltaNum}`;
      } else {
        throw new RangeError(prefix + "天气不能为空");
      }
    }
    if (!/^(true|false)$/i.test(row.cold)) throw new RangeError(prefix + "冷天标记 cold 仅接受 true 或 false");
    row.cold = row.cold.toLowerCase() === "true";
    if (row.mode === "ground" && row.mach !== "") throw new RangeError(prefix + "地面工况的 Ma 须留空");

    const skipAmbientNumber = ambientModeRaw === "isa_offset" && row.ambient_c.trim() === "";
    const skipMachNumber = row.mode === "flight" && row.mach.trim() === "" && hasExplicitTasSpeed;
    try {
      for (const field of Object.keys(ranges)) {
        if (field === "mach" && row.mode === "ground") {
          row[field] = null;
        } else if (field === "mach" && skipMachNumber) {
          delete row.mach;
        } else if (field === "ambient_c" && skipAmbientNumber) {
          delete row.ambient_c;
        } else {
          row[field] = scenarioNumber(field, row[field]);
        }
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new RangeError(prefix + error.message, {cause: error});
    }

    // Parse optional vNext physics fields, preserving explicit 0 values and omitting empty cells.
    if (ambientModeRaw) {
      if (!VALID_AMBIENT_MODES.has(ambientModeRaw)) {
        throw new RangeError(prefix + "ambient_mode 无效：“" + ambientModeRaw + "”");
      }
      row.ambient_mode = ambientModeRaw;
    }
    if (extras.isa_delta_c !== undefined && extras.isa_delta_c.trim() !== "") {
      row.isa_delta_c = parseOptionalNumber(extras.isa_delta_c, {min: -120, max: 120, name: "ISA 温差 isa_delta_c ", prefix});
    }
    if (speedModeRaw) {
      if (!VALID_SPEED_MODES.has(speedModeRaw)) {
        throw new RangeError(prefix + "speed_mode 无效：“" + speedModeRaw + "”");
      }
      row.speed_mode = speedModeRaw;
    }
    if (speedValueRaw !== "") {
      row.speed_value = parseOptionalNumber(speedValueRaw, {min: 0, max: 10000, name: "速度值 speed_value ", prefix});
    }
    const rfModeRaw = extras.recovery_factor_mode?.trim() || "";
    if (rfModeRaw) {
      if (!VALID_RF_MODES.has(rfModeRaw)) {
        throw new RangeError(prefix + "recovery_factor_mode 无效：“" + rfModeRaw + "”");
      }
      row.recovery_factor_mode = rfModeRaw;
    }
    if (extras.recovery_factor !== undefined && extras.recovery_factor.trim() !== "") {
      row.recovery_factor = parseOptionalNumber(extras.recovery_factor, {min: 0, max: 2, name: "恢复因子 recovery_factor ", prefix});
    }
    const skinModeRaw = extras.skin_mode?.trim() || "";
    if (skinModeRaw) {
      if (!VALID_SKIN_MODES.has(skinModeRaw)) {
        throw new RangeError(prefix + "skin_mode 无效：“" + skinModeRaw + "”");
      }
      row.skin_mode = skinModeRaw;
    }
    if (extras.skin_c !== undefined && extras.skin_c.trim() !== "") {
      row.skin_c = parseOptionalNumber(extras.skin_c, {min: -273.15, max: 1000, name: "蒙皮温度 skin_c ", prefix});
    }
    const solarModeRaw = extras.solar_mode?.trim() || "";
    if (solarModeRaw) {
      row.solar_mode = solarModeRaw;
    }
    if (extras.solar_irradiance_w_m2 !== undefined && extras.solar_irradiance_w_m2.trim() !== "") {
      row.solar_irradiance_w_m2 = parseOptionalNumber(extras.solar_irradiance_w_m2, {min: 0, max: 5000, name: "太阳辐照度 solar_irradiance_w_m2 ", prefix});
    }
    if (extras.ground_wind_speed_m_s !== undefined && extras.ground_wind_speed_m_s.trim() !== "") {
      row.ground_wind_speed_m_s = parseOptionalNumber(extras.ground_wind_speed_m_s, {min: 0, max: 200, name: "地面风速 ground_wind_speed_m_s ", prefix});
    }
    if (extras.cabin_pressure_pa !== undefined && extras.cabin_pressure_pa.trim() !== "") {
      row.cabin_pressure_pa = parseOptionalNumber(extras.cabin_pressure_pa, {min: 0, max: 500000, name: "舱压 cabin_pressure_pa ", prefix});
    }
    if (extras.ambient_is_skin !== undefined && extras.ambient_is_skin.trim() !== "") {
      if (!/^(true|false)$/i.test(extras.ambient_is_skin.trim())) {
        throw new RangeError(prefix + "ambient_is_skin 仅接受 true 或 false");
      }
      row.ambient_is_skin = extras.ambient_is_skin.trim().toLowerCase() === "true";
    }
    const parseTempMap = (rawJson, colName) => {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch (cause) {
        throw new SyntaxError(prefix + colName + " 不是有效 JSON", {cause});
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new RangeError(prefix + colName + " 须为 JSON 对象");
      }
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new RangeError(prefix + colName + " 键 “" + k + "” 的值须为有限数字");
        }
      }
      return parsed;
    };
    if (extras.zone_temperatures_json !== undefined && extras.zone_temperatures_json.trim() !== "") {
      row.zone_temperatures = parseTempMap(extras.zone_temperatures_json, "zone_temperatures_json");
    }
    if (extras.cabin_temp_overrides_json !== undefined && extras.cabin_temp_overrides_json.trim() !== "") {
      row.cabin_temp_overrides_c = parseTempMap(extras.cabin_temp_overrides_json, "cabin_temp_overrides_json");
    }

    if (!row.label.trim()) row.label = scenarioLabel(row);
    return row;
  });
}

/** Quote text according to RFC 4180, retaining binary64 round-trip precision. @param {unknown} value */
function encodeField(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

/** Read one CSV column value from a scenario row, serializing overrides as JSON. */
function readCsvValue(row, key) {
  if (key === "zone_temperatures_json") {
    const map = row.zone_temperatures;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      return JSON.stringify(map);
    }
    return "";
  }
  if (key === "cabin_temp_overrides_json") {
    const map = row.cabin_temp_overrides_c;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      return JSON.stringify(map);
    }
    return "";
  }
  const value = row[key];
  return value === undefined || value === null ? "" : value;
}

/** Check whether any scenario uses extended vNext fields beyond the legacy 9 columns. */
function hasExtendedFields(scenarios) {
  return scenarios.some(row => row && typeof row === "object" && extendedScenarioFields.some(key => {
    if (key === "zone_temperatures_json") {
      return row.zone_temperatures && typeof row.zone_temperatures === "object"
        && Object.keys(row.zone_temperatures).length > 0;
    }
    if (key === "cabin_temp_overrides_json") {
      return row.cabin_temp_overrides_c && typeof row.cabin_temp_overrides_c === "object"
        && Object.keys(row.cabin_temp_overrides_c).length > 0;
    }
    return row[key] !== undefined && row[key] !== null && row[key] !== "";
  }));
}

/** Serialize project inputs only, with a UTF-8 BOM for spreadsheet interoperability.
 * Emits the legacy 9-column header when all rows are legacy, or appends optional vNext columns
 * whenever any row populates them (or `options.includeExtended` is true).
 * @param {object[]} scenarios @param {{includeExtended?: boolean}} [options] */
export function serializeScenarioCsv(scenarios, options = {}) {
  const fields = options?.includeExtended || hasExtendedFields(scenarios)
    ? allScenarioCsvFields
    : scenarioFields;
  const lines = scenarios.map(row => fields.map(key => encodeField(readCsvValue(row, key))).join(","));
  return "\uFEFF" + [fields.join(","), ...lines].join("\r\n") + "\r\n";
}
