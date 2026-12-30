import {Check, ListFilter} from "lucide-react";
import {AppTooltip} from "../workbench/ui/AppTooltip";
import {
  Button, Checkbox, Input, Label, Popover, PopoverContent, PopoverTrigger, Switch,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/design-system/index.js";
import React, {useEffect, useMemo, useRef, useState} from "react";
import {ArrowRight, Download, RotateCcw, Search, Upload} from "lucide-react";
import {request, saveFile} from "../model";
import {calculationInput} from "./graph";
import {formatValue} from "./values";
import {blueprintPartsForGroup, categoryForGroup, nodeForBlueprintPart, PARAMETER_CATEGORIES} from "./pipelineModel";
import {convertUnit, displayParamValue, effectiveValue, pairedGlazingItemId, PARAM_OPTIONS, PARAM_ROW_KEYS, parsePath, readPath} from "./parameterDiff";
import {ariaSort, nextSingleSort, SortButton, sortRows} from "./TableSort";
import {WorkflowSelect} from "./Select";
import "./parameter-panel.css";

const greek = {delta: "δ", Delta: "Δ", lambda: "λ", epsilon: "ϵ", varepsilon: "ε", tau: "τ"};
const options = PARAM_OPTIONS;
const rowKeys = PARAM_ROW_KEYS;
const effective = effectiveValue;
const convert = convertUnit;
const display = displayParamValue;

/** Parse just the catalog's scientific notation. All content stays in text nodes. @param {object} props */
function LatexSymbol({latex}) {
  const tokens = latex.match(/\\[A-Za-z]+|\d+|[^\s]/g) || [];
  let cursor = 0;
  /** Read a single atom, descending into grouped subscripts. @returns {React.ReactNode} */
  function atom() {
    const token = tokens[cursor++];
    if (token === "{") return <mrow>{sequence()}</mrow>;
    if (token === "\\mathrm" || token === "\\text") {
      const start = ++cursor;
      while (cursor < tokens.length && tokens[cursor] !== "}") cursor++;
      return <mi mathvariant="normal">{tokens.slice(start, cursor++).join("")}</mi>;
    }
    if (/^\d/.test(token)) return <mn>{token}</mn>;
    if (token === ",") return <mo>,</mo>;
    return <mi>{greek[token?.slice(1)] || token}</mi>;
  }
  /** Bind scripts to the preceding atom. @returns {React.ReactNode[]} */
  function sequence() {
    const nodes = [];
    while (cursor < tokens.length && tokens[cursor] !== "}") {
      const index = cursor;
      const base = atom();
      let sub, sup;
      while (tokens[cursor] === "_" || tokens[cursor] === "^") {
        if (tokens[cursor++] === "_") sub = atom();
        else sup = atom();
      }
      nodes.push(<React.Fragment key={index}>{sub && sup ? <msubsup>{base}{sub}{sup}</msubsup> :
        sub ? <msub>{base}{sub}</msub> : sup ? <msup>{base}{sup}</msup> : base}</React.Fragment>);
    }
    if (tokens[cursor] === "}") cursor++;
    return nodes;
  }
  const accessible = normalized(latex);
  return <math aria-label={accessible}><mrow>{sequence()}</mrow></math>;
}

/** Normalize the raw expression and the visible Greek symbol for lookup. @param {string} text */
function normalized(text) {
  return text.replace(/\\(?:mathrm|text)/g, "").replace(/\\([a-zA-Z]+)/g, (_, name) => greek[name] || name)
    .replace(/[{}_\s]/g, "").toLowerCase();
}

/** Update one cloned document. Prune sparse overrides when restoring an absent value.
 * @param {object} project @param {string[]} keys @param {unknown} value @param {object} [reference] */
function assignPath(project, keys, value, reference) {
  /** Descend by stable row identity, creating only legitimate sparse table records.
   * @param {object} parent @param {number} index */
  function visit(parent, index) {
    const key = index === 0 && keys[index] === "aircraft" && project.model ? "model" : keys[index];
    if (index === keys.length - 1) {
      if (value === undefined) delete parent[key];
      else parent[key] = structuredClone(value);
      return;
    }
    if (Array.isArray(parent)) {
      const table = keys[index - 1];
      const column = rowKeys[table];
      const explicit = key.startsWith("#");
      let row = explicit ? parent[Number(key.slice(1))] : parent.find(entry => String(entry[column]) === key);
      if (!row) {
        if (value === undefined) return;
        if (!column || explicit || table === "nodes") throw new Error("找不到参数行 " + keys.join("."));
        row = {[column]: column === "number" ? Number(key) : key};
        parent.push(row);
      }
      visit(row, index + 1);
      if (value === undefined && table !== "nodes" && Object.keys(row).length === 1 &&
        !readPath(reference, keys.slice(0, index + 1))) parent.splice(parent.indexOf(row), 1);
      return;
    }
    if (!Object.hasOwn(parent, key)) {
      if (value === undefined) return;
      parent[key] = Object.hasOwn(rowKeys, key) ? [] : {};
    }
    visit(parent[key], index + 1);
    if (value === undefined && !Object.keys(parent[key]).length && !readPath(reference, keys.slice(0, index + 1))) delete parent[key];
  }
  visit(project, 0);
}

/** Validate display drafts before starting an undo transaction. @param {object} item @param {string} text */
function parseDraft(item, text) {
  if (item.kind === "ids") {
    const ids = text.trim() ? text.trim().split(/[,，\s]+/).map(Number) : [];
    if (new Set(ids).size === ids.length && ids.every(id => Number.isInteger(id) && id >= 4 && id <= 26)) return ids;
    throw new RangeError("请输入 4 至 26 的不重复框号，以逗号分隔");
  }
  const value = convert(Number(text), item.scale, true);
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) || !Number.isFinite(value) ||
    (item.min != null && value < item.min) || (item.max != null && value > item.max) ||
    (item.kind === "integer" && !Number.isInteger(value))) {
    throw new RangeError("请输入 " + display(item, item.min) + " 至 " + display(item, item.max) +
      " 之间的" + (item.kind === "integer" ? "整数" : "数值"));
  }
  return value;
}

/** Keep drafts local until a single blur, including the one initiated by Enter. @param {object} props */
function ParameterInput({item, controller}) {
  const [draft, setDraft] = useState(null);
  const cancel = useRef(false);
  const {locked, edit, notify} = controller;
  useEffect(() => { setDraft(null); }, [item.current]);
  const common = {"data-param-id": item.id, "aria-label": item.label, disabled: locked || item.readonly};
  if (item.kind === "enum") return <WorkflowSelect {...common} compact className="param-enum-select"
    value={item.current} options={item.choices.map(key => ({value: key, label: options[key] || key}))}
    onChange={val => edit(item, val)}/>;
  if (item.kind === "boolean") return <Checkbox {...common} checked={item.current}
    onCheckedChange={checked => edit(item, checked)}/>;
  return <Input {...common} type="text" inputMode={item.kind === "ids" ? "text" : "decimal"} autoComplete="off"
    value={draft ?? display(item, item.current)} onChange={event => setDraft(event.target.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.stopPropagation();
      event.preventDefault();
      cancel.current = event.key === "Escape";
      event.currentTarget.blur();
    }}
    onBlur={() => {
      const discard = cancel.current;
      cancel.current = false;
      setDraft(null);
      if (discard || locked || draft === null) return;
      let value;
      try { value = parseDraft(item, draft); }
      catch (error) {
        if (!(error instanceof RangeError)) throw error;
        notify(item.label + "：" + error.message);
        return;
      }
      edit(item, value);
    }}/>;
}

/** Publish a transient drawing and module target without changing the selected formula. @param {object} item @param {object} controller */
function focusEvents(item, {onHover, setGroup}) {
  const {id, group, label, nodeId} = item;
  const activate = () => onHover({source: "param", id, group, label, nodeId});
  return {
    onMouseEnter: activate,
    onMouseLeave: event => { if (!event.currentTarget.contains(document.activeElement)) onHover(null); },
    onFocus: () => { setGroup(group); activate(); },
    onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) onHover(null); },
  };
}

/** Keep the engineering unit attached to the editable magnitude. @param {object} props */
function Quantity({item, controller}) {
  return <div className="param-quantity" data-kind={item.kind}>
    <ParameterInput {...{item, controller}}/>
    {item.display_unit !== "-" && <small>{item.display_unit}</small>}
  </div>;
}

/** Show signed changes and restore exactly one field. @param {object} props */
function Difference({item, controller}) {
  if (!item.changed) return <AppTooltip text={controller.baseline}><Check className="wb-default" size={14} aria-label={controller.baseline}/></AppTooltip>;
  const delta = typeof item.current === "number" ? convert(item.current, item.scale) - convert(item.base, item.scale) : null;
  const original = display(item, item.base);
  return <div className="param-delta">
    <AppTooltip text={item.label + " 原值 " + original}>
      <span tabIndex={0}>{delta === null ? "原 " + original : <>{delta > 0 ? "+" : ""}{formatValue(delta, 8)} <small>(原 {original})</small></>}</span>
    </AppTooltip>
    {!item.readonly && <AppTooltip text={"恢复" + item.label}>
      <Button variant="ghost" size="sm" type="button" className="param-revert" aria-label={"恢复" + item.label}
        disabled={controller.locked} onClick={() => controller.restore([item])}><RotateCcw size={13}/></Button>
    </AppTooltip>}
  </div>;
}

/** Numeric delta magnitude for sorting modified rows. @param {object} item */
function sortDeltaValue(item) {
  if (!item.changed) return null;
  if (typeof item.current === "number" && typeof item.base === "number") {
    return convert(item.current, item.scale) - convert(item.base, item.scale);
  }
  return 1;
}

/** Sortable display value for one parameter cell. @param {object} item */
function sortItemValue(item) {
  if (typeof item.current === "number") return convert(item.current, item.scale);
  if (typeof item.current === "boolean") return item.current;
  return display(item, item.current);
}

/** Render a four-column scalar sheet or a keyed matrix with interactive column sorting. @param {object} props */
function ParameterTable({group, controller}) {
  const [sort, setSort] = useState(null);
  const {schema, matches} = group;
  const difference = "与" + controller.baseline + "差值";
  const toggle = key => setSort(prev => nextSingleSort(prev, key));

  if (!schema) {
    const sortedMatches = sortRows(matches, sort, {
      label: item => item.label,
      symbol: item => normalized(item.symbol_latex || ""),
      value: sortItemValue,
      delta: sortDeltaValue,
    });
    const scalarCols = [["label", "参数"], ["symbol", "符号"], ["value", "数值"], ["delta", difference]];
    return <Table className="param-sheet param-scalars" data-param-table={group.id}>
      <TableHeader><TableRow>{scalarCols.map(([key, name]) => {
        const dir = sort?.key === key ? sort.direction : undefined;
        return <TableHead key={key} scope="col" aria-sort={ariaSort(dir)} data-sort-key={key}>
          <SortButton direction={dir} data-param-sort={`${group.id}:${key}`} onClick={() => toggle(key)}>{name}</SortButton>
        </TableHead>;
      })}</TableRow></TableHeader>
      <TableBody>{sortedMatches.map(item => <TableRow key={item.id} data-changed={item.changed} {...focusEvents(item, controller)}>
        <TableHead scope="row">{item.label}</TableHead><TableCell><LatexSymbol latex={item.symbol_latex}/></TableCell>
        <TableCell data-changed={item.changed}><Quantity {...{item, controller}}/></TableCell><TableCell><Difference {...{item, controller}}/></TableCell>
      </TableRow>)}</TableBody>
    </Table>;
  }

  const ids = new Set(matches.map(item => item.id));
  const rawRows = schema.rows.filter(row => row.items.some(item => ids.has(item.id)));
  const rows = sortRows(rawRows, sort, (row, key) => {
    if (key === "__key") return typeof row[schema.key] === "number" ? row[schema.key] : row.label;
    if (key === "__delta") {
      const changed = row.items.filter(item => item.changed);
      if (!changed.length) return null;
      return Math.max(...changed.map(item => Math.abs(sortDeltaValue(item) ?? 1)));
    }
    const cell = row.items.find(item => item.column === key);
    return cell ? sortItemValue(cell) : null;
  });
  const heading = group.id === "frames" ? "框号" : group.id === "segments" ? "舱段" : "窗型";
  const first = schema.rows[0];
  const keyDir = sort?.key === "__key" ? sort.direction : undefined;
  const deltaDir = sort?.key === "__delta" ? sort.direction : undefined;
  return <div className="param-scroll"><Table className="param-sheet" data-param-table={group.id}>
    <TableHeader><TableRow>
      <TableHead scope="col" aria-sort={ariaSort(keyDir)} data-sort-key="__key">
        <SortButton direction={keyDir} data-param-sort={`${group.id}:__key`} onClick={() => toggle("__key")}>{heading}</SortButton>
      </TableHead>
      {schema.columns.map(column => {
        const item = first.items.find(cell => cell.column === column);
        const symbol = item.symbol_latex.replace("," + first[schema.key] + "}", ",i}").replace("{" + first[schema.key] + "}", "{i}");
        const dir = sort?.key === column ? sort.direction : undefined;
        return <TableHead key={column} scope="col" aria-sort={ariaSort(dir)} data-sort-key={column}>
          <SortButton direction={dir} data-param-sort={`${group.id}:${column}`} onClick={() => toggle(column)}>
            {item.label.slice(first.label.length).trim()} <LatexSymbol latex={symbol}/>
          </SortButton>
        </TableHead>;
      })}
      <TableHead scope="col" aria-sort={ariaSort(deltaDir)} data-sort-key="__delta">
        <SortButton direction={deltaDir} data-param-sort={`${group.id}:__delta`} onClick={() => toggle("__delta")}>{difference}</SortButton>
      </TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(row => {
      const changed = row.items.filter(item => item.changed);
      const target = row.items.find(item => ids.has(item.id));
      return <TableRow key={row[schema.key]} data-changed={!!changed.length}>
        <TableHead scope="row" {...focusEvents(target, controller)}>{row.label}</TableHead>
        {row.items.map(item => <TableCell key={item.id} data-changed={item.changed} {...focusEvents(item, controller)}>
          <Quantity {...{item, controller}}/></TableCell>)}
        <TableCell {...focusEvents(target, controller)}>{changed.length ? changed.map(item =>
          <div key={item.id}>{changed.length > 1 && item.label.slice(row.label.length)}
            <Difference {...{item, controller}}/></div>) : <AppTooltip text={controller.baseline}><Check className="wb-default" size={14} aria-label={controller.baseline}/></AppTooltip>}</TableCell>
      </TableRow>;
    })}</TableBody>
  </Table></div>;
}

/** Edit original catalog paths while grouping rows by engineering category. @param {object} props */
export function ParameterPanel({catalog, project, baselineProject, initialProject, busy, navigation,
  onHover, onModifiedNodes, onEditProject, onImportResult, onOpenFormula, notify}) {
  const [query, setQuery] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [origin, setOrigin] = useState("default");
  const [category, setCategory] = useState("all");
  const [groupId, setGroup] = useState("");
  const [pending, setPending] = useState(false);
  const file = useRef(null);
  const panel = useRef(null);
  const scroll = useRef(null);
  const [exportOpen, setExportOpen] = useState(false);
  const reference = origin === "initial" ? initialProject : baselineProject;
  const baseline = origin === "initial" ? "初始值" : "默认";
  const locked = busy || pending;
  const groups = useMemo(() => {
    if (!catalog || !project) return [];
    const tables = Object.values(catalog.table_schemas);
    const all = [...catalog.scalar_items, ...tables.flatMap(table => table.rows.flatMap(row => row.items))];
    const fields = new Map(all.map(item => [item.id, {...item, keys: parsePath(item.path)}]));
    const velocity = (project.model ?? project.aircraft).inside_convection_mode === "velocity";
    for (const item of fields.values()) {
      item.label = item.label.replace(/^B4 /, "4 框前隔板 ").replace(/^B26 /, "26 框后隔板 ");
      const owner = project.workflow.nodes.find(n => n.id === item.main_view_node_id && n.type === item.owner_node_type)
        ?? project.workflow.nodes.find(n => n.type === item.owner_node_type);
      item.nodeId = owner?.id;
      item.current = effective(project, item, fields);
      item.base = effective(reference, item, fields);
      item.changed = JSON.stringify(item.current) !== JSON.stringify(item.base);
      if (item.id === (velocity ? "inside_convection_w_m2_k" : "inside_air_speed_m_s")) item.readonly = true;
    }
    return catalog.groups.map(group => {
      const schema = catalog.table_schemas[group.id];
      const items = [...fields.values()].filter(item => item.group === group.id);
      const rows = schema?.rows.map(row => ({...row, items: row.items.map(item => fields.get(item.id))}));
      return {...group, category: categoryForGroup(group.id), items, schema: schema && {...schema, rows}, count: items.filter(item => item.changed).length};
    }).filter(group => group.items.length && (group.id !== "equipment" ||
      project.workflow.nodes.some(node => node.id === "n22" && node.type === "loads.equipment" &&
        ![node.visibility, node.config?.visibility].some(value => ["local", "internal", "redacted"].includes(value)))));
  }, [catalog, project, reference]);
  const changed = groups.reduce((total, group) => total + group.count, 0);
  const modifiedKey = groups.flatMap(group => group.items.filter(item => item.changed && item.nodeId).map(item => item.nodeId)).sort().join(",");
  useEffect(() => {
    onModifiedNodes?.(new Set(modifiedKey ? modifiedKey.split(",") : []));
  }, [modifiedKey, onModifiedNodes]);
  const term = normalized(query);
  const displayed = groups.filter(group => category === "all" || category === group.category)
    .map(group => ({...group, matches: group.items.filter(item =>
      (!onlyChanged || item.changed) && (!term || [item.label, item.id, item.symbol_latex, item.path, group.label].some(text =>
        normalized(text).includes(term) || text.toLowerCase().includes(query.trim().toLowerCase()))))}))
    .filter(group => group.matches.length)
    .sort((a, b) => Number(!!a.schema) - Number(!!b.schema));
  const active = displayed.find(group => group.id === groupId) || displayed[0];
  const physicalPart = ["bulkheads", "floor", "glazing_conduction", "glazing_optical"].includes(active?.id)
    ? blueprintPartsForGroup(active.id)[0] : null;
  const formula = physicalPart && nodeForBlueprintPart(physicalPart, project.workflow);
  const formulaNode = formula?.nodeId ?? active?.matches[0].nodeId;

  // Only explicit navigation into parameters may clear filters. Tab and view switches never do.
  useEffect(() => {
    if (!navigation) return;
    setCategory(navigation.category);
    setGroup(navigation.group);
    setQuery("");
    setOnlyChanged(false);
    const frame = requestAnimationFrame(() => {
      const body = scroll.current;
      const target = body.querySelector('[data-param-group="' + navigation.group + '"]');
      const rear = navigation.part === "partition-b26" && target?.querySelector('[data-param-id^="bulkheads.B26."]');
      body.scrollTop = rear ? body.scrollTop + rear.getBoundingClientRect().top - body.getBoundingClientRect().top - 50
        : target?.offsetTop ?? 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [navigation]);

  /** Track the first visible group so footer actions refer to the table being read. */
  function followScroll() {
    const body = scroll.current;
    const first = [...body.children].find(group => group.offsetTop + group.offsetHeight > body.scrollTop + 30);
    if (first?.dataset.paramGroup) setGroup(first.dataset.paramGroup);
  }

  /** Apply a single validated draft and keep mutually dependent values consistent. @param {object} item @param {unknown} value */
  function edit(item, value) {
    if (locked || item.readonly || JSON.stringify(value) === JSON.stringify(item.current)) return;
    const next = structuredClone(project);
    if (item.group === "equipment") {
      for (const field of groups.find(group => group.id === "equipment").items) assignPath(next, field.keys, field.current);
    }
    if (item.id === "inside_convection_mode") {
      const boundary = groups.find(group => group.id === "boundary").items;
      const speed = boundary.find(field => field.id === "inside_air_speed_m_s");
      const coefficient = boundary.find(field => field.id === "inside_convection_w_m2_k");
      if (value === "velocity") {
        delete (next.model ?? next.aircraft).inside_convection_w_m2_k;
        assignPath(next, speed.keys, speed.current);
      } else {
        delete (next.model ?? next.aircraft).inside_air_speed_m_s;
        assignPath(next, coefficient.keys, coefficient.current);
      }
    }
    assignPath(next, item.keys, value);
    // Keep physical windshield, vent and observation count & single-window area synced across conduction and solar optics.
    const pairedId = pairedGlazingItemId(item.id);
    if (pairedId) {
      const paired = groups.flatMap(group => group.items).find(field => field.id === pairedId);
      if (paired && !paired.readonly) assignPath(next, paired.keys, value);
    }
    onEditProject(next);
  }

  /** Restore a field, family or the complete catalog in one undo step. @param {object[]} items */
  function restore(items) {
    if (locked) return;
    const next = structuredClone(project);
    const reset = new Set(items);
    const allFields = new Map(groups.flatMap(group => group.items.map(item => [item.id, item])));
    for (const item of items) {
      const pairedId = pairedGlazingItemId(item.id);
      if (pairedId && allFields.has(pairedId)) reset.add(allFields.get(pairedId));
    }
    if (items.some(item => item.id === "inside_convection_mode" && item.changed)) {
      groups.find(group => group.id === "boundary").items.filter(item =>
        ["inside_air_speed_m_s", "inside_convection_w_m2_k"].includes(item.id)).forEach(item => reset.add(item));
    }
    for (const item of reset) {
      const raw = readPath(reference, item.keys);
      assignPath(next, item.keys, raw, reference);
    }
    // An absent override can inherit a different value from an untouched parent field.
    for (const item of reset) {
      if (item.readonly || effective(next, item, allFields) === item.base) continue;
      if (item.group === "equipment" || item.id === "floor.length_m" ||
        ["crossings", "stringer_length_m"].includes(item.column)) assignPath(next, item.keys, item.base);
    }
    onHover(null);
    onEditProject(next);
  }

  /** Send the same stripped workflow used by calculation. Discard stale asynchronous imports.
   * @param {string} format @param {File} [upload] */
  async function transfer(format, upload) {
    if (locked) return;
    if (!["csv", "json"].includes(format)) { notify("请选择 CSV 或 JSON 参数文件"); return; }
    const workflow = calculationInput(project.workflow);
    const payload = {format, project: {...project, workflow}, workflow};
    const host = panel.current;
    setPending(true);
    try {
      if (upload) {
        const result = await request("/api/workflow/parameters/import", {...payload, text: await upload.text()});
        if (panel.current !== host || latest.current !== project) {
          notify("工程已切换或变更，未应用导入参数");
          return;
        }
        onImportResult(result.project, result.workflow);
        notify("参数导入成功");
      } else {
        const data = await request("/api/workflow/parameters/export", payload, true);
        saveFile(data, "thermal-parameters." + format);
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      notify((upload ? "参数导入失败：" : "参数导出失败：") + error.message);
    } finally {
      setPending(false);
    }
  }

  const latest = useRef(project);
  useEffect(() => { latest.current = project; }, [project]);
  const controller = {edit, restore, locked, onHover, setGroup, baseline, notify};
  const categoryOptions = [
    {value: "all", label: "全部参数", badge: changed > 0 ? changed : null, badgeTone: "amber"},
    ...PARAMETER_CATEGORIES.map(({id, label}) => {
      const count = groups.filter(group => group.category === id).reduce((n, group) => n + group.count, 0);
      return {value: id, label, badge: count > 0 ? count : null, badgeTone: "amber"};
    }),
  ];
  const originOptions = [
    {value: "default", label: "默认"},
    {value: "initial", label: "初始值", disabled: !initialProject},
  ];
  return <section ref={panel} className="parameter-panel" aria-label="工程参数表" data-testid="parameter-panel">
    <div className="param-tools">
      <WorkflowSelect aria-label="参数分组" data-testid="parameter-category" className="param-category-select"
        value={category} options={categoryOptions} onChange={val => {
          setCategory(val); setGroup(""); scroll.current.scrollTop = 0;
        }}/>
      <Label className="param-search"><Search size={14}/><Input type="search" value={query} aria-label="搜索参数"
        placeholder="搜索参数或符号" onChange={event => {
          setQuery(event.target.value); setGroup(""); scroll.current.scrollTop = 0;
        }}/></Label>
      <div className="param-files">
        <Label className="wb-compare"><ListFilter size={14}/>
          <AppTooltip text="仅显示已修改参数" side="bottom">
            <Switch aria-label="仅看已改" checked={onlyChanged} onCheckedChange={checked => {
              setOnlyChanged(checked); setGroup(""); scroll.current.scrollTop = 0;
            }}/>
          </AppTooltip>
          <span className={`wf-count-badge ${changed ? "is-amber" : ""}`}>{changed}</span>
        </Label>
        <div className="param-origin-box"><span>基准:</span>
          <WorkflowSelect aria-label="恢复基准" compact className="param-origin-select"
            value={origin} options={originOptions} onChange={setOrigin}/>
        </div>
        <Input type="file" hidden ref={file} accept=".csv,.json" aria-label="选择参数文件" onChange={event => {
          const upload = event.target.files[0];
          event.target.value = "";
          if (upload) transfer(upload.name.split(".").pop().toLowerCase(), upload);
        }}/>
        <AppTooltip text="导入参数">
          <Button variant="ghost" size="sm" type="button" aria-label="导入参数" disabled={locked} onClick={() => file.current.click()}><Upload size={15}/></Button>
        </AppTooltip>
        <Popover open={exportOpen} onOpenChange={setExportOpen}>
          <AppTooltip text="导出参数">
            <PopoverTrigger asChild><Button variant="ghost" size="sm" type="button" aria-label="导出参数"><Download size={15}/></Button></PopoverTrigger>
          </AppTooltip>
          <PopoverContent className="w-auto">{["csv", "json"].map(format => <Button variant="ghost" size="sm" key={format} type="button" data-param-export={format} disabled={locked}
            onClick={() => { setExportOpen(false); transfer(format); }}>{format.toUpperCase()}</Button>)}</PopoverContent>
        </Popover>
        <AppTooltip text="全部恢复">
          <Button variant="ghost" size="sm" type="button" disabled={!changed || locked} aria-label="全部恢复"
            onClick={() => restore(groups.flatMap(group => group.items))}><RotateCcw size={15}/></Button>
        </AppTooltip>
      </div>
    </div>
    <div className="param-groups" ref={scroll} onScroll={followScroll}>
      {!displayed.length && <p className="empty-state">没有匹配的参数</p>}
      {displayed.map(group => <section className="param-group" data-param-group={group.id} key={group.id}>
        <h3>{group.label}</h3><ParameterTable {...{group, controller}}/>
      </section>)}
    </div>
    <footer>
      <Button variant="ghost" size="sm" type="button" disabled={!formulaNode} onClick={() => onOpenFormula(formulaNode, formula?.port)}>查看本组公式推导 <ArrowRight size={14}/></Button>
      <AppTooltip text={active?.label} side="top">
        <Button variant="ghost" size="sm" type="button" disabled={!active?.count || locked}
          onClick={() => restore(active.items)}>恢复本组{baseline}</Button>
      </AppTooltip>
    </footer>
  </section>;
}
