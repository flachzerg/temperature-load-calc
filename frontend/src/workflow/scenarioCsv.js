/** The nine fields shared by the input editor and the interchange file. */
export const scenarioFields = ["id", "label", "mode", "weather", "altitude_m", "ambient_c", "cabin_c", "mach", "cold"];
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

/** Return a complete validated replacement, without mutating existing inputs. @param {string} source */
export function parseScenarioCsv(source) {
  const [header, ...data] = records(source);
  if (header?.length !== scenarioFields.length || header.some((key, i) => key !== scenarioFields[i])) {
    throw new SyntaxError("工况 CSV 表头须依次为 " + scenarioFields.join(","));
  }
  if (!data.length) throw new RangeError("工况 CSV 至少需要一条工况");
  const ids = new Set();
  return data.map((cells, index) => {
    const prefix = "CSV 第 " + (index + 2) + " 条记录，";
    if (cells.length !== scenarioFields.length) throw new SyntaxError(prefix + "应有 9 列，实际 " + cells.length + " 列");
    const row = Object.fromEntries(scenarioFields.map((key, i) => [key, cells[i]]));
    if (!row.id.trim()) throw new RangeError(prefix + "工况 ID 不能为空");
    if (ids.has(row.id)) throw new RangeError(prefix + "工况 ID 重复 “" + row.id + "”");
    ids.add(row.id);
    if (!["ground", "flight"].includes(row.mode)) throw new RangeError(prefix + "模式须为 ground 或 flight");
    if (!row.weather.trim()) throw new RangeError(prefix + "天气不能为空");
    if (!/^(true|false)$/i.test(row.cold)) throw new RangeError(prefix + "冷天标记 cold 仅接受 true 或 false");
    row.cold = row.cold.toLowerCase() === "true";
    if (row.mode === "ground" && row.mach !== "") throw new RangeError(prefix + "地面工况的 Ma 须留空");
    try {
      for (const field of Object.keys(ranges)) {
        row[field] = field === "mach" && row.mode === "ground" ? null : scenarioNumber(field, row[field]);
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new RangeError(prefix + error.message, {cause: error});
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

/** Serialize project inputs only, with a UTF-8 BOM for spreadsheet interoperability. @param {object[]} scenarios */
export function serializeScenarioCsv(scenarios) {
  const lines = scenarios.map(row => scenarioFields.map(key => encodeField(row[key])).join(","));
  return "\uFEFF" + [scenarioFields.join(","), ...lines].join("\r\n") + "\r\n";
}
