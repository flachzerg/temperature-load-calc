/** Resolve catalog and file identities independently of the host's draft keys. */
import {formatValue} from "../../workflow/values.js";

/** Prefer opened documents over their source manifests, grouping derived variants beneath their parent baseline.
 * @param {object[]} presets @param {object} files */
export function fleetItems(presets, files) {
  const opened = Object.entries(files).map(([key, file]) => {
    const preset = file.preset ?? file;
    const project = file.project ?? preset.default_project;
    const title = file.label || file.title || project?.name || preset.title || "本地工程";
    const version = project?.schema_version ?? file.schema_version ?? preset.schema_version;
    const parentId = file.parentId ?? file.parent_id ?? file.derivedFrom ?? null;
    return {
      ...preset,
      ...file,
      key,
      sessionKey: file.key,
      default_project: project,
      title: version != null ? title.replace(/\s*\|\s*v\d+$/i, "") : title,
      domain_id: project?.domain_id ?? file.domain_id ?? preset.domain_id,
      schema_version: version,
      parentId: parentId || null,
      parentName: file.parentName ?? file.parent_name ?? null,
      changeSummary: file.changeSummary ?? file.change_summary ?? "",
      persisted: Boolean(file.persisted),
    };
  });

  // Group derived children right beneath their matching parent item (by key or id).
  const byParent = new Map();
  const rootOpened = [];
  const allRoots = [...presets, ...opened];
  const rootMatchIds = new Set();
  for (const item of presets) {
    if (item.key) rootMatchIds.add(item.key);
    if (item.id) rootMatchIds.add(item.id);
  }
  for (const item of opened) {
    if (item.key) rootMatchIds.add(item.key);
    if (item.libraryId) rootMatchIds.add(item.libraryId);
  }

  for (const item of opened) {
    if (item.parentId && rootMatchIds.has(item.parentId) && item.parentId !== item.key && item.parentId !== item.libraryId) {
      const bucket = byParent.get(item.parentId) || [];
      bucket.push({...item, lineageDepth: 1});
      byParent.set(item.parentId, bucket);
    } else {
      rootOpened.push({...item, lineageDepth: 0});
    }
  }

  const ordered = [];
  const visited = new Set();
  const appendWithChildren = (node, depth = 0) => {
    if (visited.has(node.key)) return;
    visited.add(node.key);
    ordered.push({...node, lineageDepth: depth});
    const keysToCheck = [node.key, node.id, node.libraryId].filter(Boolean);
    for (const pid of keysToCheck) {
      const children = byParent.get(pid);
      if (children) {
        for (const child of children) appendWithChildren(child, 1);
      }
    }
  };

  for (const base of presets) appendWithChildren(base, 0);
  for (const item of rootOpened) appendWithChildren(item, 0);
  for (const item of allRoots) {
    if (!visited.has(item.key)) ordered.push({...item, lineageDepth: 0});
  }
  return ordered;
}

/** Preserve discovery order and prefer a translated label over a raw ID. @param {object[]} items */
export function fleetDomains(items) {
  const domains = new Map();
  for (const item of items) {
    const id = item.domain_id;
    if (id) domains.set(id, displayLabel(item.domain_title || item.domain_label || domains.get(id) || id));
  }
  return domains;
}

/** Search the visible title and manifest metadata within one optional domain.
 * @param {object[]} items @param {Map<string,string>} domains @param {string} filter @param {string} query */
export function filterFleet(items, domains, filter, query) {
  const needle = query.trim().toLowerCase();
  return items.filter(item => (!filter || item.domain_id === filter) &&
    [item.title, item.label, item.subtitle, item.id, item.domain_id, domains.get(item.domain_id), item.key]
      .join(" ").toLowerCase().includes(needle));
}

/** Keep internal field separators out of display text. @param {unknown} text @returns {string} */
export function displayLabel(text) {
  return String(text ?? "").replace(/[_\u00b7|~]+|\s+\/\s+/g, " ").replace(/\s+/g, " ").trim();
}

/** Count the default package only, even if other packages are available.
 * @param {object} item @returns {number|undefined} */
export function defaultCaseCount(item) {
  const project = item.project ?? item.default_project ?? item;
  const sets = project.scenario_sets ?? item.scenario_sets ?? [];
  const id = project.default_scenario_set_id ?? item.default_scenario_set_id;
  const pack = sets.find(set => set.id === id) ?? sets[0];
  return pack?.scenarios?.length ?? project.scenarios?.length ?? item.scenarios?.length ?? item.case_count;
}

/** Read physical collections from the document without depending on a preset or graph.
 * @param {object} item @returns {string[]} */
export function fleetSpecs(item) {
  const model = (item.project ?? item.default_project ?? item).model ?? {};
  const count = defaultCaseCount(item);
  return [
    Array.isArray(model.devices) && model.devices.length + " 台设备",
    Array.isArray(model.layers) && model.layers.length + " 层壁面",
    count != null && count + " 工况",
  ].filter(Boolean);
}

/** Project a complete pair of envelope extrema, never a single selected reading.
 * @param {object} [summary] @param {number} [expectedCount] @returns {object} */
export function fleetEnvelope(summary, expectedCount) {
  const range = summary?.envelopeRange;
  const expected = summary?.expectedCount ?? expectedCount;
  if (!Number.isFinite(range?.cold?.total_w) || !Number.isFinite(range?.hot?.total_w)) {
    return {state: "empty", expected};
  }
  return {
    state: summary.stale ? "stale" : "current",
    count: range.count,
    rows: [range.cold, range.hot].map((row, index) => ({
      label: index ? "最热" : "最冷", tone: index ? "amber" : "cyan",
      detail: displayLabel(row.short_label || row.label),
      value: (row.total_w < 0 ? "−" : "+") + formatValue(Math.abs(row.total_w) / 1000, 2) + " kW",
    })),
  };
}

/** Describe the wall and installed nameplate power independently of the selected case.
 * @param {object} item @param {object} [summary] @returns {object} */
export function fleetBreakdown(item, summary) {
  const model = (item.project ?? item.default_project ?? item).model ?? {};
  const {devices, layers, area_m2: area} = model;
  const count = defaultCaseCount(item);
  const rows = [];
  if (Number.isFinite(area)) rows.push({label: "壁面面积", value: formatValue(area, 3) + " m²"});
  if (Array.isArray(layers)) rows.push({label: "壁面分层", value: layers.length + " 层"});
  if (Array.isArray(devices)) {
    const rated = devices.length && devices.every(device => Number.isFinite(device.power_w))
      ? devices.reduce((sum, device) => sum + device.power_w, 0) : undefined;
    rows.push({label: "内部设备", value: devices.length + " 台"});
    if (rated != null) rows.push({label: "额定功率", value: formatValue(rated, 2) + " W"});
  }
  if (count != null) rows.push({label: "默认工况", value: count + " 个"});
  return {
    title: displayLabel(item.title || item.label || model.name || "机型方案"),
    rows, envelope: fleetEnvelope(summary, count),
  };
}
