/** Resolve catalog and file identities independently of the host's draft keys. */
import {measure} from "../../workflow/values.js";

/** Prefer opened documents over their source manifests. @param {object[]} presets @param {object} files */
export function fleetItems(presets, files) {
  const opened = Object.entries(files).map(([key, file]) => {
    const preset = file.preset ?? file;
    const project = file.project ?? preset.default_project;
    const title = file.label || file.title || project?.name || preset.title || key;
    const version = project?.schema_version ?? file.schema_version ?? preset.schema_version;
    return {...preset, ...file, key, sessionKey: file.key, default_project: project,
      title: version != null ? title.replace(/\s*\|\s*v\d+$/i, "") : title,
      domain_id: project?.domain_id ?? file.domain_id ?? preset.domain_id,
      schema_version: version};
  });
  return [...presets, ...opened];
}

/** Preserve discovery order and prefer a translated label over a raw ID. @param {object[]} items */
export function fleetDomains(items) {
  const domains = new Map();
  for (const item of items) {
    const id = item.domain_id;
    if (id) domains.set(id, item.domain_title || item.domain_label || domains.get(id) || id.replaceAll("_", " "));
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

/** Count actual graph nodes, declared tables and scenarios across all sets. @param {object} item */
export function fleetTopology(item) {
  const project = item.default_project ?? item;
  const nodes = project.workflow?.nodes ?? item.workflow?.nodes ?? item.node_catalog;
  const tables = item.entity_schemas ?? project.entity_schemas;
  const model = project.model ?? item.model;
  const sets = project.scenario_sets ?? item.scenario_sets;
  const cases = sets?.reduce((count, set) => count + (set.scenarios?.length ?? 0), 0)
    ?? project.scenarios?.length ?? item.scenarios?.length ?? item.case_count;
  return [
    {label: "节点", value: nodes?.length ?? item.node_count},
    {label: "实体表", value: tables?.length ?? item.entity_table_count ?? (model && Object.values(model).filter(Array.isArray).length)},
    {label: "工况", value: cases},
  ].filter(row => row.value != null);
}

/** Color signed readings by direction, retaining a neutral treatment for missing data. @param {unknown} value */
export function readingTone(value) {
  if (value == null || value === "") return "neutral";
  if (/^[-−]/.test(String(value).trim())) return "cyan";
  return /^\+?\d/.test(String(value).trim()) ? "amber" : "emerald";
}

/** Show only the share of declared readings present in a fresh result. @param {object[]} metrics @param {object} [summary] */
export function metricCoverage(metrics, summary) {
  if (!summary?.current || summary.stale || summary.current.pending) return 0;
  if (!metrics.length) return 1;
  return metrics.filter(({key}) => summary.current[key] != null && summary.current[key] !== "").length / metrics.length;
}

/** Use only manifest measurements or document counts, never inferred contributions.
 * @param {object} item @param {object} [summary] @param {object[]} [topology] */
export function fleetBreakdown(item, summary, topology = fleetTopology(item)) {
  const title = item.title || item.label || item.key;
  const current = summary?.current;
  if (!current) return {title, subtitle: "模型结构", rows: topology};
  const rows = (item.view_projection?.metrics ?? []).map(metric => {
    const raw = current[metric.key];
    const signed = metric.unit === "W" && raw > 0 ? "+" : "";
    return {label: metric.label || metric.key, value: signed + measure({...metric, value: raw}), tone: readingTone(raw)};
  });
  const status = current.pending ? "待计算" : summary.stale ? "待重算" : current.status || summary.status || "已计算";
  return {title, subtitle: current.short_label || current.label || current.scenario_id,
    headline: summary.badgeText, headlineTone: readingTone(summary.badgeText), rows,
    footer: {label: "状态", value: status, tone: current.pending || summary.stale ? "amber" : "emerald"}};
}
