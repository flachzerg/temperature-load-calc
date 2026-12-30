import React, {useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {
  ArrowUpRight, BookOpen, ClipboardCheck, ClipboardList, CloudSun, Download, FileCode2, FolderOpen, Layers3,
  LayoutGrid, PanelTop, Plane, Plus, Radiation, Save, Settings2, Thermometer, Upload, Users,
} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Tabs, TabsContent, TabsList, TabsTrigger} from "@/components/ui/tabs";
import {Choice} from "./controls";
import {MethodInputs} from "./fields";
import {MethodResults, Overview} from "./results";
import {WorkflowWorkbench} from "./workflow";
import {WorkflowSelect} from "./workflow/Select";
import {METHODS, STORAGE_KEY, materialize, numeric, request, saveFile, update, versionProject} from "./model";
import {TooltipProvider} from "@/components/ui/tooltip";
import {AppTooltip} from "./workbench/ui/AppTooltip";
import {getDomainUI, registerDomainUI} from "./workbench/domainUI";
import {registerThermalCabinUI} from "./domains/thermal_cabin/index.js";
import {exportProject, prepareProject} from "./domains/thermal_cabin/editor/editorModel";
import {runGuardedDerivation} from "./workbench/state/workbenchHistory.js";
import {ThemeProvider} from "./design-system/themes/ThemeProvider";
import "./design-system/tokens/layers.css";
import "./design-system/tokens/geometry.css";
import "./design-system/tokens/base.css";
import "./styles.css";
import "./workbench/workbench.css";

registerThermalCabinUI(registerDomainUI);

const METHOD_ICONS = {
  overview: LayoutGrid, environment: Thermometer, wall: Layers3, glazing: PanelTop,
  floor: ClipboardList, radiation: Radiation, internal: Users, project: Settings2,
};

/** Follow the work area breakpoint without mounting duplicate form controls. */
function useWideMethodLayout() {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 64rem)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 64rem)");
    const updateWidth = (event) => setWide(event.matches);
    query.addEventListener("change", updateWidth);
    return () => query.removeEventListener("change", updateWidth);
  }, []);
  return wide;
}

/**
 * Make inputs and calculation results independently reachable on a narrow screen.
 * @param {{view: string, inputs: React.ReactNode, results: React.ReactNode, tab: string, onTab: (tab: string) => void}} props
 * @returns {React.ReactNode} The responsive method editor and results layout.
 */
function MethodWorkspace({view, inputs, results, tab, onTab}) {
  const wide = useWideMethodLayout();
  if (view === "project") return inputs;
  if (wide) {
    return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-4">
      {inputs}
      {results}
    </div>;
  }
  return <Tabs value={tab} onValueChange={onTab}>
    <TabsList aria-label="计算分块内容"><TabsTrigger value="inputs">参数</TabsTrigger>
      <TabsTrigger value="results">计算结果</TabsTrigger></TabsList>
    <TabsContent className="min-w-0" value="inputs">{inputs}</TabsContent>
    <TabsContent className="min-w-0" value="results">{results}</TabsContent>
  </Tabs>;
}

/**
 * Request metadata and a file for the three version operations.
 * @param {{mode: string, onClose: () => void, onSave: (fields: FormData) => Promise<void>}} props
 * @returns {React.JSX.Element} The selected version operation form.
 */
function VersionDialog({mode, onClose, onSave}) {
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const solar = mode === "solar";
  const importing = mode === "import";
  const title = solar ? "导入太阳辐照廓线" : importing ? "导入 CSV 工况版本" : "另存工况版本";
  /**
   * Submit the dialog and surface errors without losing form contents.
   * @param {React.FormEvent<HTMLFormElement>} event The selected version operation.
   * @returns {Promise<void>}
   */
  async function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setWorking(true);
    setError("");
    try {
      await onSave(fields);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setWorking(false);
    }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !working) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{solar
          ? "CSV 表头使用 altitude_m 和 solar_w_m2。"
          : importing
            ? "从 CSV 创建新版本，并沿用当前版本的飞机结构、材料及辐照廓线。"
            : "将当前工况、飞机结构、材料及辐照廓线另存为独立版本。"}</DialogDescription>
      </DialogHeader>
      <form id="version-form" className="grid gap-4" onSubmit={submit}>
        <div className="grid gap-1.5"><Label htmlFor="set-id">{solar ? "廓线 ID" : "版本 ID"}</Label>
          <Input id="set-id" name="id" pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}"} autoComplete="off" required /></div>
        {!solar && <div className="grid gap-1.5"><Label htmlFor="set-name">版本名称</Label>
          <Input id="set-name" name="name" autoComplete="off" required /></div>}
        <div className="grid gap-1.5"><Label htmlFor="set-source">{solar ? "辐照来源及日照条件" : "工况来源"}</Label>
          <Input id="set-source" name="source" autoComplete="off" required={solar} /></div>
        {solar && <div className="grid gap-1.5"><Label htmlFor="altitude-basis">辐照高度基准</Label>
          <Choice id="altitude-basis" name="basis" defaultValue="msl" options={[["msl", "海拔 MSL"], ["agl", "离地 AGL"]]} /></div>}
        {(importing || solar) && <div id="csv-picker" className="grid gap-1.5"><Label htmlFor="csv-source">CSV 文件</Label>
          <Input id="csv-source" type="file" name="csv" accept=".csv,text/csv" required /></div>}
        {error && <p id="dialog-error" role="alert" className="break-all text-sm text-destructive">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={working} onClick={onClose}>取消</Button>
          <Button type="submit" disabled={working}>{solar ? "导入廓线" : "保存版本"}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/**
 * Render independent controls for the version, current case and calculation method.
 * @param {object} props Current selections, project inputs and navigation actions.
 * @returns {React.JSX.Element} Desktop and narrow-screen navigation with one selected version.
 */
function Sidebar({
  project, versionIndex, caseIndex, view, onView, onVersion, onCase, onDialog, onCopy, onSchema,
  onValidate, onVersionDownload, busy,
}) {
  const version = project.scenario_sets[versionIndex];
  return <aside className="grid min-w-0 grid-cols-1 gap-4 border-b bg-card px-4 py-4 sm:grid-cols-[minmax(12rem,.8fr)_minmax(0,1.6fr)] xl:flex xl:flex-col xl:border-r xl:border-b-0 xl:px-4 xl:py-5">
    <div className="grid gap-2">
      <div className="flex items-center justify-between">
        <Label htmlFor="version" className="text-xs text-muted-foreground">工况版本</Label>
        <AppTooltip label="另存版本" side="right">
          <Button id="new-version" variant="ghost" size="icon-xs" aria-label="另存版本" onClick={() => onDialog("copy")}><Plus /></Button>
        </AppTooltip>
      </div>
      <Choice id="version" value={version.id} onChange={onVersion}
          options={project.scenario_sets.map((item) => [item.id, item.name])} />
      <div className="flex flex-wrap gap-1">
        <Button id="import-csv" variant="ghost" size="xs" onClick={() => onDialog("import")}><Upload /> 导入工况 CSV</Button>
        <Button id="validate-version" variant="ghost" size="xs" onClick={onValidate} disabled={busy}>
          <ClipboardCheck /> 校验本版本
        </Button>
        <Button id="download-version" variant="ghost" size="xs" onClick={onVersionDownload} disabled={busy}>
          <Download /> 本版本输入 JSON
        </Button>
        <Button id="download-schema" variant="ghost" size="xs" onClick={onSchema}><FileCode2 /> 输入格式说明</Button>
      </div>
    </div>
    <div className="grid min-w-0 gap-2 rounded-lg border bg-muted/25 p-3 sm:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] xl:hidden">
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-h-6 items-center justify-between gap-1">
          <Label htmlFor="case-picker" className="text-xs">本批工况</Label>
          <AppTooltip label="复制当前工况" side="top">
            <Button variant="ghost" size="icon-xs" aria-label="复制当前工况" onClick={onCopy}><Plus /></Button>
          </AppTooltip>
        </div>
        <Choice id="case-picker" value={String(caseIndex)} onChange={(index) => onCase(Number(index))}
            options={version.scenarios.map((item, index) => [String(index), item.label || item.id])} />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="method-picker" className="min-h-6 text-xs">计算分块</Label>
        <Choice id="method-picker" value={view} onChange={onView}
            options={Object.entries(METHODS).map(([key, item]) => [key, item.label])} />
      </div>
    </div>
    <div className="hidden gap-1.5 border-t pt-3 xl:grid">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">本批工况</span>
        <AppTooltip label="复制当前工况" side="right">
          <Button id="add-case" variant="ghost" size="icon-xs" aria-label="复制当前工况" onClick={onCopy}><Plus /></Button>
        </AppTooltip>
      </div>
      <div id="case-nav" aria-label="本批工况" className="batch-menu flex max-h-[18rem] flex-col gap-1 overflow-x-hidden overflow-y-auto">
        {version.scenarios.map((item, index) => {
          const Icon = item.mode === "flight" ? Plane : CloudSun;
          return <Button key={index} type="button" variant={index === caseIndex ? "secondary" : "ghost"}
              aria-pressed={index === caseIndex} data-scenario-id={item.id}
              className={"w-full shrink-0 justify-start px-2.5 text-xs " + (index === caseIndex ? "case-selected" : "")}
              onClick={() => onCase(index)}><Icon />
            <span className="truncate">{item.label || item.id || "未命名工况"}</span>
            <span className="ml-auto font-mono text-[10px] text-muted-foreground">{item.altitude_m} m</span>
          </Button>;
        })}
      </div>
    </div>
    <nav aria-label="计算分块" className="hidden flex-col gap-1 border-t pt-3 xl:flex">
      {Object.entries(METHODS).map(([name, method]) => {
        const Icon = METHOD_ICONS[name];
        return <Button key={name} data-view={name} aria-current={view === name ? "page" : undefined}
          variant={view === name ? "secondary" : "ghost"} className="justify-start px-2.5" onClick={() => onView(name)}>
          <Icon /> {method.label}
        </Button>;
      })}
    </nav>
  </aside>;
}

/**
 * Pin the operating condition and zone at the top of every calculation page.
 * @param {object} props Selected scenario, zones, zone selector and result freshness.
 * @returns {React.JSX.Element} The current calculation context.
 */
function ContextBar({scenario, zones, zoneIndex, onZone, record, stale}) {
  return <section id="active-case" aria-label="当前工况" aria-live="polite"
      className="header-plot sticky top-0 z-10 flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-card p-4">
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{scenario.mode === "flight" ? "飞行" : "地面"}</Badge>
        <h2 className="font-semibold" data-testid="case-title">{scenario.label}</h2>
        {stale && <Badge variant="outline" className="bg-amber-50 text-amber-900">待重新计算</Badge>}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>海拔 <b>{scenario.altitude_m} m</b></span>
        <span>外温 <b>{scenario.ambient_c} °C</b></span>
        {record && <span>整机净热载荷 <b>{numeric(record.total_w / 1000)} kW</b></span>}
      </div>
    </div>
    <div className="flex items-center gap-2">
      <Label htmlFor="zone" className="shrink-0 text-xs">当前舱段</Label>
      <Choice id="zone" value={String(zoneIndex)} onChange={(index) => onZone(Number(index))}
          options={zones.map((zone, index) => [String(index), zone.name])} />
    </div>
  </section>;
}

/**
 * Run the schema-driven case editors, calculation results and report exports.
 * @param {object} props Classic project source, visibility and shared project controls.
 * @returns {React.JSX.Element} The workbench and its active dialog.
 */
function ClassicWorkbench({active, initialProject, projectTools, onStored}) {
  const [schema, setSchema] = useState(null);
  const [project, setProject] = useState(null);
  const [versionIndex, setVersionIndex] = useState(0);
  const [caseIndex, setCaseIndex] = useState(0);
  const [zoneIndex, setZoneIndex] = useState(0);
  const [view, setView] = useState("overview");
  const [methodTab, setMethodTab] = useState("inputs");
  const [batch, setBatch] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [note, setNote] = useState({text: "正在载入工程", state: "normal"});
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState("");
  const saved = useRef(null);
  const generation = useRef(0);
  const requestIndex = useRef(0);
  const version = project?.scenario_sets[versionIndex];
  const scenario = version?.scenarios[caseIndex] || version?.scenarios[0];
  const zones = version?.aircraft.zones || [];
  const zone = zones[zoneIndex] || zones[0];
  const current = batch?.scenario_set_id === version?.id
    ? batch?.cases.find((item) => item.scenario_id === scenario.id) : undefined;
  const zoneResult = current?.zones.find((item) => item.zone_id === zone.id);
  const method = METHODS[view];
  const invalidCase = note.caseScoped && note.state === "error"
    ? note.text.match(/\.scenarios\[(\d+)\](?:\.zone_overrides\.([\w-]+)\.([\w]+))?/)
    : null;

  /**
   * Publish an accessible status message.
   * @param {string} text The status or validator diagnostic.
   * @param {string} [state] The status severity and appearance.
   * @param {boolean} [caseScoped] Whether the diagnostic came from the selected version alone.
   * @returns {void}
   */
  function status(text, state = "normal", caseScoped = false) {
    setNote({text, state, caseScoped});
  }

  /**
   * Compute against a frozen input and discard superseded asynchronous results.
   * @param {object} input The open project.
   * @param {string} setId The selected scenario version.
   * @returns {Promise<void>}
   */
  async function run(input, setId) {
    const call = ++requestIndex.current;
    const edits = generation.current;
    setBusy(true);
    status("正在计算本批工况");
    const submitted = structuredClone({project: versionProject(input, setId), scenario_set_id: setId});
    try {
      const result = await request("/api/calculate", submitted);
      if (generation.current !== edits || requestIndex.current !== call) return;
      setBatch(result);
      setSnapshot(submitted);
      status("计算完成 " + result.cases.length + " 个工况", "ok");
    } catch (cause) {
      if (requestIndex.current === call && generation.current === edits) status(cause.message, "error", true);
    } finally {
      if (requestIndex.current === call) setBusy(false);
    }
  }

  /** Replace the project, with optional selection and persistence of its saved snapshot. */
  function load(incoming, select = 0, preserveSaved = false) {
    const next = materialize(incoming);
    generation.current += 1;
    if (!preserveSaved) saved.current = structuredClone(next);
    setProject(next);
    setVersionIndex(select);
    setCaseIndex(0);
    setZoneIndex(0);
    setBatch(null);
    setSnapshot(null);
    return next;
  }

  useEffect(() => {
    /** Load the classic schema only when a v1 workspace is first opened. */
    async function boot() {
      try {
        const [contract, input] = await Promise.all([request("/api/schema"), initialProject || request("/api/example")]);
        setSchema(contract);
        const next = load(input);
        await run(next, next.scenario_sets[0].id);
        if (!initialProject) onStored(localStorage.getItem(STORAGE_KEY));
      } catch (cause) {
        status(cause.message, "error");
      }
    }
    boot();
  }, []);

  /** Edit the chosen version and mark existing numerical output as stale. */
  function change(field, value) {
    generation.current += 1;
    setProject((prior) => update(prior, field, value));
    setSnapshot(null);
    status("参数已修改，重新计算以更新结果", "dirty");
  }

  /** Switch version and immediately calculate its independent input snapshot. */
  function switchVersion(id) {
    const index = project.scenario_sets.findIndex((item) => item.id === id);
    generation.current += 1;
    setVersionIndex(index);
    setCaseIndex(0);
    setZoneIndex(0);
    setBatch(null);
    setSnapshot(null);
    run(project, id);
  }

  /**
   * Select a result row and focus its calculation trace.
   * @param {string} scenarioId The selected scenario identifier.
   * @param {string} zoneId The selected zone identifier.
   * @returns {void}
   */
  function selectResult(scenarioId, zoneId) {
    const index = version.scenarios.findIndex((item) => item.id === scenarioId);
    const selected = zones.findIndex((item) => item.id === zoneId);
    if (index >= 0) setCaseIndex(index);
    if (selected >= 0) setZoneIndex(selected);
    requestAnimationFrame(() => document.getElementById("method-results")?.focus());
  }

  /**
   * Validate the current version in isolation and optionally download its inputs.
   * @param {boolean} download Whether to save the verified input locally.
   * @returns {Promise<void>} Completion of validation and any download.
   */
  async function validateVersion(download = false) {
    const call = ++requestIndex.current;
    const input = versionProject(project, version.id);
    const edits = generation.current;
    setBusy(true);
    try {
      await request("/api/validate", {project: input});
      if (generation.current !== edits || requestIndex.current !== call) return;
      if (download) saveFile(JSON.stringify(input, null, 2) + "\n", version.id + "-input.json");
      status(download ? "已导出本版本的工程输入 JSON" : "本版本参数校验通过", "ok");
    } catch (cause) {
      if (generation.current === edits && requestIndex.current === call) status(cause.message, "error", true);
    } finally {
      if (requestIndex.current === call) setBusy(false);
    }
  }

  /**
   * Open the case and editor identified by the shared input validator.
   * @returns {void}
   */
  function openInvalidCase() {
    const [, index, zoneId, field] = invalidCase;
    const targetZone = zones.findIndex((item) => item.id === zoneId);
    setCaseIndex(Number(index));
    if (targetZone >= 0) setZoneIndex(targetZone);
    setMethodTab("inputs");
    setView(field === "window_projection_m2" ? "glazing" : zoneId ? "internal" : "environment");
  }

  /**
   * Copy the active case with a unique identifier, then open its editor.
   * @returns {void}
   */
  function copyCase() {
    const base = scenario.id.slice(0, 48);
    let suffix = 2;
    while (version.scenarios.some((item) => item.id === base + "-" + suffix)) suffix++;
    const copy = {...structuredClone(scenario), id: base + "-" + suffix, label: scenario.label + "（副本）"};
    change(["scenario_sets", versionIndex, "scenarios"], [...version.scenarios, copy]);
    setCaseIndex(version.scenarios.length);
    setMethodTab("inputs");
    setView("environment");
  }

  /** Validate, persist and download the complete engineering project. */
  async function saveProject() {
    if (!project) return;
    const copy = structuredClone(project);
    try {
      await request("/api/validate", {project: copy});
      saved.current = copy;
      const text = JSON.stringify(copy);
      localStorage.setItem(STORAGE_KEY, text);
      onStored(text, true);
      saveFile(JSON.stringify(copy, null, 2) + "\n", "thermal-load-project.json");
      status("已保存工程 JSON");
    } catch (cause) {
      status(cause.message, "error");
    }
  }

  /**
   * Save imported conditions or a snapshot while preserving previously saved versions.
   * @param {FormData} fields The operation's ID, metadata and optional data file.
   * @returns {Promise<void>}
   */
  async function saveVersion(fields) {
    const id = String(fields.get("id")).trim();
    const source = String(fields.get("source")).trim();
    if (dialog === "solar") {
      const imported = await request("/api/import-solar", {
        project: {...project, scenario_sets: [version]}, scenario_set_id: version.id, profile_id: id, source,
        altitude_basis: fields.get("basis"), csv: await fields.get("csv").text(),
      });
      change(["scenario_sets", versionIndex, "solar_profiles"], imported.project.scenario_sets[0].solar_profiles);
      setDialog("");
      status("已导入辐照廓线，可在工况中引用", "dirty");
      return;
    }
    const name = String(fields.get("name")).trim();
    const next = structuredClone(saved.current);
    if (next.scenario_sets.some((item) => item.id === id)) throw new Error("版本 ID 已存在：" + id);
    if (dialog === "import") {
      const base = {...next, scenario_sets: [structuredClone(version)]};
      const imported = await request("/api/import", {
        project: base, base_scenario_set_id: version.id, scenario_set_id: id, name, source,
        csv: await fields.get("csv").text(),
      });
      next.scenario_sets.push(imported.project.scenario_sets.at(-1));
    } else {
      const copied = {...structuredClone(version), id, name};
      if (source) copied.source = source;
      next.scenario_sets.push(copied);
    }
    await request("/api/validate", {project: next});
    const text = JSON.stringify(next);
    localStorage.setItem(STORAGE_KEY, text);
    onStored(text, true);
    saved.current = next;
    const versions = project.scenario_sets.map((item, index) =>
      dialog === "copy" && index === versionIndex ? next.scenario_sets[index] : item);
    versions.push(next.scenario_sets.at(-1));
    const updated = load({...project, scenario_sets: versions}, versions.length - 1, true);
    setDialog("");
    setView("overview");
    await run(updated, id);
  }

  /**
   * Export exactly the batch version shown as calculated.
   * @param {"docx" | "html" | "csv" | "json"} kind The requested output format.
   * @returns {Promise<void>}
   */
  async function exportBatch(kind) {
    try {
      const file = await request("/api/export", {...snapshot, kind}, true);
      const names = {docx: "thermal-load-report.docx", html: "thermal-load-calculation.html"};
      saveFile(file, names[kind] ?? "thermal-load-results." + kind);
      status("已生成 " + kind.toUpperCase());
    } catch (cause) {
      status(cause.message, "error");
    }
  }

  return <section className="project-workspace classic-workspace" hidden={!active}>
    {active && <header className="project-header">
      {projectTools}
      <strong className="classic-badge">旧版模式</strong>
      <div className="workflow-actions">
        <Button id="save-project" variant="outline" size="sm" aria-label="保存工程 JSON"
          disabled={!project} onClick={saveProject}><Save /><span>保存工程 JSON</span></Button>
        <Button id="calculate" size="sm" aria-label="计算本批工况" disabled={!version || busy}
          onClick={() => run(project, version.id)}><span>计算本批工况</span><ArrowUpRight /></Button>
      </div>
    </header>}
    <div className="classic-scroll">
    {version && schema ? <div className="mx-auto grid min-h-full w-full max-w-[1800px] xl:grid-cols-[250px_minmax(0,1fr)]">
      <Sidebar {...{project, versionIndex, caseIndex, view}} onView={(next) => { setMethodTab("inputs"); setView(next); }} onVersion={switchVersion}
        onCase={setCaseIndex} onDialog={setDialog} onCopy={copyCase} busy={busy}
        onValidate={() => validateVersion()} onVersionDownload={() => validateVersion(true)}
        onSchema={() => saveFile(JSON.stringify(schema, null, 2) + "\n", "thermal-load-project.schema.json")} />
      <main className="min-w-0 px-3 pb-10 pt-5 sm:px-5 lg:px-7">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground"><BookOpen size={13} /> <span>{version.aircraft.name}</span><span>{method.label}</span></div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-[2rem]">{method.title}</h1>
          </div>
          <p className="text-xs text-muted-foreground">{method.summary}</p>
        </div>
        <ContextBar scenario={scenario} zones={zones} zoneIndex={zones.indexOf(zone)} onZone={setZoneIndex} record={current}
          stale={Boolean(batch && !snapshot)} />
        <div className={"min-h-9 " + (note.state === "error"
          ? "my-2 rounded-md border border-destructive/30 bg-red-50 px-3 text-destructive"
          : note.state === "dirty" ? "text-amber-800" : "text-muted-foreground")}>
          <p id={active ? "status" : undefined} data-state={note.state} role={note.state === "error" ? "alert" : "status"}
            className="wrap-anywhere py-2 text-xs leading-relaxed">{note.text}</p>
          {invalidCase && <Button type="button" size="xs" variant="outline" className="mb-2" onClick={openInvalidCase}>
            打开有误工况
          </Button>}
        </div>
        {view === "overview" ? <div className="grid gap-4">
          <Overview batch={batch} current={current} onChoose={selectResult} onExport={exportBatch} exportEnabled={Boolean(snapshot)} />
          <MethodResults {...{view, scenario, zone}} result={zoneResult} formulas={batch?.formulas}
            stale={!snapshot} onView={(next) => {
              setMethodTab("results");
              setView(next);
              requestAnimationFrame(() => document.getElementById("method-results")?.focus());
            }} />
        </div> : <MethodWorkspace view={view} tab={methodTab} onTab={setMethodTab} inputs={
          <div className="min-w-0"><MethodInputs
              key={view + "." + version.id + "." + caseIndex + "." + zoneIndex} editor={{project, schema, change}}
              {...{view, versionIndex, caseIndex, zoneIndex: zones.indexOf(zone)}} onImportSolar={() => setDialog("solar")}
              onRemoveCase={() => {
                change(["scenario_sets", versionIndex, "scenarios"], version.scenarios.filter((_, index) => index !== caseIndex));
                setCaseIndex(Math.max(0, caseIndex-1));
              }} /></div>
        } results={view !== "project" && <MethodResults key={view + "." + scenario.id + "." + zone.id}
            {...{view, scenario, zone}} result={zoneResult} formulas={batch?.formulas} stale={!snapshot} />} />}
      </main>
    </div> : <p id={active ? "status" : undefined} role={note.state === "error" ? "alert" : "status"} className="p-5 text-sm">{note.text}</p>}
    </div>
    {dialog && <VersionDialog key={dialog} mode={dialog} onClose={() => setDialog("")} onSave={saveVersion} />}
  </section>;
}

/** Name imported projects from their own metadata, falling back to their filename. @param {object} project @param {string} fileName */
function projectName(project, fileName) {
  const name = project.name || project.project_name || project.title || project.model?.name || project.aircraft?.name || project.scenario_sets?.[0]?.name || fileName;
  return String(name).replace(/\s*\u00b7\s*/g, " ");
}

/** Discover each workflow revision without merging incompatible node catalogs. @param {AbortSignal} signal */
async function discover(signal) {
  let catalog;
  try {
    catalog = await request("/api/workflows?api_version=5", undefined, false, signal);
  } catch (error) {
    if (![400, 404, 422].includes(error.status)) throw error;
    catalog = await request("/api/workflows", undefined, false, signal);
  }
  if (![4, 5].includes(catalog.api_version) || !catalog.presets?.length) throw new Error("缺少可用的工作流目录");
  return catalog.presets.map(preset => catalog.api_version === 4
    ? {...preset, domain_id: "thermal_cabin", node_catalog: catalog.node_catalog, parameter_catalog: catalog.parameter_catalog}
    : preset);
}

/** Choose blank creation or baseline derivation and drop straight into the 4-zone inline design workbench.
 * @param {{open: boolean, baselines: object[], busy: boolean, error: string, onClose: () => void, onPick: (source: string, name: string) => void}} props */
function CreateAircraftDialog({open, baselines, busy, error, onClose, onPick}) {
  const [name, setName] = useState("");
  /** Extract compact, human-readable model facts for the creation cards. @param {object} item @returns {string[]} */
  function aircraftBaselineFacts(item) {
    const breakdown = getDomainUI(item?.domain_id || "thermal_cabin")?.catalogBreakdown?.(item);
    const byLabel = new Map((breakdown?.rows ?? []).map(row => [row.label, row.value]));
    const project = item?.default_project || {};
    const model = project.model || project.aircraft || {};
    const rawFrames = Array.isArray(model.frames)
      ? model.frames.length
      : Array.isArray(model.frame_stations)
        ? model.frame_stations.length
        : model.frame_range?.first != null && model.frame_range?.last != null
          ? model.frame_range.last - model.frame_range.first + 1
          : 0;
    const rawZones = Array.isArray(model.zones) ? model.zones.length : 0;
    const rawSegments = Array.isArray(model.segments) ? model.segments.length : 0;
    const rawScenarios = Array.isArray(project.scenario_sets)
      ? project.scenario_sets.reduce((total, set) => total + (Array.isArray(set.scenarios) ? set.scenarios.length : 0), 0)
      : 0;
    const framesFact = byLabel.get("隔框") || (rawFrames > 0 ? `${rawFrames} 框` : "参数化机体");
    const zonesRaw = byLabel.get("温区");
    const zonesFact = zonesRaw
      ? zonesRaw.replace(/\s*个$/, " 温区")
      : rawZones > 0
        ? `${rawZones} 温区`
        : "基础温区";
    const lengthFact = byLabel.get("舱长") || "";
    const segRaw = byLabel.get("舱段");
    const segFact = segRaw
      ? segRaw.replace(/\s*段$/, " 舱段")
      : rawSegments > 0
        ? `${rawSegments} 舱段`
        : "";
    const casesRaw = byLabel.get("默认工况");
    const casesFact = casesRaw
      ? casesRaw.replace(/\s*个$/, " 工况")
      : rawScenarios > 0
        ? `${rawScenarios} 工况`
        : "可编辑工况";
    return [...new Set([framesFact, zonesFact, lengthFact || segFact, casesFact].filter(Boolean))];
  }
  useEffect(() => { if (open) setName(""); }, [open]);
  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="create-aircraft-dialog" data-testid="create-aircraft-dialog">
      <DialogHeader className="create-aircraft-header">
        <div className="create-aircraft-title-row">
          <span className="create-aircraft-icon"><Plane size={18}/></span>
          <div>
            <DialogTitle>新建机型</DialogTitle>
            <DialogDescription>创建后直接进入「机体建模」工作区进行编辑</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div className="create-aircraft-body">
        <Label className="create-aircraft-name" htmlFor="new-aircraft-name">
          <span>机型名称</span>
          <Input id="new-aircraft-name" value={name} disabled={busy} autoComplete="off"
            placeholder="留空使用默认名称" onChange={event => setName(event.target.value)}/>
        </Label>
        <div className="create-aircraft-options">
          <Button type="button" variant="outline" className="create-aircraft-card create-aircraft-blank"
            data-create-source="blank" disabled={busy} onClick={() => onPick("blank", name.trim())}>
            <span className="create-aircraft-card-icon"><Plus size={16}/></span>
            <span className="create-aircraft-card-copy"><strong>空白机型</strong><small>从空白模板开始，逐项录入尺寸与结构</small></span>
            <ArrowUpRight size={15} className="create-aircraft-card-arrow" aria-hidden="true"/>
          </Button>
          <div className="create-aircraft-baselines">
            <div className="create-aircraft-section-title">
              <span><Layers3 size={14} aria-hidden="true"/>基于内置模板新建</span>
              <small className="create-aircraft-count">{baselines.length} 个内置模板</small>
            </div>
            <div className="create-aircraft-baseline-list">
              {baselines.map(item => <Button key={item.key || item.id} type="button" variant="outline"
                className="create-aircraft-card" data-create-source={item.id} disabled={busy}
                onClick={() => onPick(item.id, name.trim())}>
                <span className="create-aircraft-card-icon"><Plane size={15} aria-hidden="true"/></span>
                <span className="create-aircraft-card-copy">
                  <strong>{item.title}</strong>
                  <span className="create-aircraft-facts">
                    {aircraftBaselineFacts(item).map(fact => <small key={fact}>{fact}</small>)}
                  </span>
                </span>
                <ArrowUpRight size={15} className="create-aircraft-card-arrow" aria-hidden="true"/>
              </Button>)}
            </div>
          </div>
        </div>
        {error && <p role="alert" className="create-aircraft-error">{error}</p>}
      </div>
      <DialogFooter className="create-aircraft-footer">
        <Button type="button" variant="outline" size="default" disabled={busy} onClick={onClose}>取消</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** Preserve the classic editor and run all v2/v3/vNext projects inside the 4-zone flat workbench (no fullscreen editor jump).
 * @returns {React.JSX.Element} */
function App() {
  const [selected, setSelected] = useState("v2");
  const [sessions, setSessions] = useState({v2: {id: "v2"}});
  const [workflowSessions] = useState(() => new Map());
  const [sessionSummaries, setSessionSummaries] = useState({});
  const [focusRightTab, setFocusRightTab] = useState(null);
  const [files, setFiles] = useState({});
  const [persistedScenarioPacks, setPersistedScenarioPacks] = useState([]);
  const [materialsCatalog, setMaterialsCatalog] = useState([]);
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const fileControl = useRef(null);
  const focusSeq = useRef(0);
  const promotedKeys = useRef(new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const deriveSeqRef = useRef(0);
  const classic = ["v1", "file-v1", "saved-v1"].includes(selected);
  const [presets, setPresets] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      discover(controller.signal),
      request("/api/aircraft/baselines-vnext", undefined, false, controller.signal).catch(() => null),
      request("/api/library/aircraft", undefined, false, controller.signal).catch(() => ({items: []})),
      request("/api/library/scenarios", undefined, false, controller.signal).catch(() => ({items: []})),
    ]).then(([list, vnextResp, libAircraftResp, libScenariosResp]) => {
      if (controller.signal.aborted) return;
      const primary = list.find(p => p.id === "handoff-cabin-20261220")
        || list.find(p => p.schema_version === 2)
        || list.find(p => p.schema_version === 3);
      if (!primary) throw new Error("缺少可编辑工程");

      const materials = Array.isArray(vnextResp?.materials) ? vnextResp.materials : [];
      if (materials.length) setMaterialsCatalog(materials);
      const vnextById = new Map((vnextResp?.baselines ?? []).map(item => [item.id, item]));
      const parametricManifest = list.find(p => p.domain_id === "thermal_cabin" && p.workflow_id === "parametric-cabin");

      const entries = list.filter(p => p.schema_version !== 1).map(p => {
        const key = p === primary ? "v2" : [p.domain_id, p.workflow_id, p.version, p.id].join("/");
        const vnextBaseline = vnextById.get(p.id);
        if (vnextBaseline && parametricManifest) {
          const prepared = prepareProject(vnextBaseline.project, materials);
          return {
            ...parametricManifest,
            id: p.id,
            title: p.title,
            subtitle: "",
            catalog_role: p.catalog_role,
            domain_id: "thermal_cabin",
            domain_title: p.domain_title || parametricManifest.domain_title,
            schema_version: 3,
            key,
            isBuiltIn: true,
            baselineId: p.id,
            default_project: prepared,
            default_scenario_set_id: prepared.scenario_sets?.[0]?.id ?? p.default_scenario_set_id,
          };
        }
        return {...p, key, isBuiltIn: true, baselineId: p.id};
      });
      setPresets(entries);

      // Hydrate persisted user aircraft & derived variants from project-local data/library/aircraft/
      const savedAircraft = Array.isArray(libAircraftResp?.items) ? libAircraftResp.items : [];
      if (savedAircraft.length) {
        const loadedFiles = {};
        for (const rec of savedAircraft) {
          if (!rec?.id || !rec?.project) continue;
          const proj = rec.project?.model?.model_version === "vnext-1"
            ? prepareProject(rec.project, materials)
            : rec.project;
          const matchedPreset = entries.find(item =>
            item.domain_id === proj.domain_id
            && item.workflow?.id === proj.workflow?.id
            && item.workflow?.version === proj.workflow?.version,
          ) || (proj.domain_id === "thermal_cabin" ? parametricManifest : null) || entries[0];
          loadedFiles[rec.id] = {
            project: proj,
            preset: matchedPreset,
            label: rec.name || proj.model?.name || "自定义机型",
            key: `lib-${rec.id}`,
            libraryId: rec.id,
            revision: rec.revision ?? proj.model?.revision ?? 1,
            baseRevision: rec.base_revision ?? 1,
            parentId: rec.parent_id ?? null,
            parentName: rec.parent_name ?? null,
            changeSummary: rec.change_summary ?? "",
            persisted: true,
            isUserAircraft: true,
          };
        }
        setFiles(old => ({...loadedFiles, ...old}));
      }

      // Hydrate persisted reusable scenario packs from project-local data/library/scenarios/
      const savedPacks = Array.isArray(libScenariosResp?.items) ? libScenariosResp.items : [];
      if (savedPacks.length) setPersistedScenarioPacks(savedPacks);
    }).catch(error => { if (!controller.signal.aborted) setOpenError(error.message); });
    return () => controller.abort();
  }, []);

  const session = sessions.v2;
  const sessionKey = session.key || session.id;
  const preset = session.preset || presets.find(item => item.key === session.id);
  const isBuiltInPreset = !files[selected] && presets.some(item => item.key === selected);

  /** Request the right dock to reveal a specific tab (`design`, `scenarios`, or `results`, plus optional subTab). @param {string} tab @param {string} [subTab] */
  function requestRightTab(tab, subTab) {
    focusSeq.current += 1;
    setFocusRightTab({tab, subTab, seq: focusSeq.current});
  }

  /** Record live per-project calculation summaries for the Fleet Rail badges and hover cards. @param {string} key @param {object} summary */
  function updateSessionSummary(key, summary) {
    setSessionSummaries(old => {
      const prev = old[key];
      if (prev?.badgeText === summary.badgeText && prev?.stale === summary.stale && prev?.current === summary.current
        && prev?.revision === summary.revision && prev?.designDirty === summary.designDirty
        && prev?.expectedCount === summary.expectedCount
        && prev?.envelopeRange?.count === summary.envelopeRange?.count
        && prev?.envelopeRange?.cold?.total_w === summary.envelopeRange?.cold?.total_w
        && prev?.envelopeRange?.hot?.total_w === summary.envelopeRange?.hot?.total_w) return old;
      return {...old, [key]: summary};
    });
  }

  /** Serialize a project cleanly for disk persistence under data/library/aircraft/. @param {object} proj */
  function serializeForLibrary(proj) {
    if (!proj) return proj;
    if (proj.model?.model_version === "vnext-1") {
      try {
        return exportProject(proj);
      } catch {
        return structuredClone(proj);
      }
    }
    return structuredClone(proj);
  }

  /** Clone the active project (including any unsaved edits) into a persisted user aircraft entry on disk.
   * @param {object|null} [snapshotOverride] @param {{sourceTitle?: string, name?: string, mode?: "variant"|"standalone", changeSummary?: string}} [meta] */
  async function cloneActiveProject(snapshotOverride = null, meta = {}) {
    if (!preset) return;
    const cached = workflowSessions.get(sessionKey);
    const source = structuredClone(
      snapshotOverride ?? cached?.history?.present?.project ?? session.project ?? preset.default_project,
    );
    const existing = files[selected];
    const rawBase = meta.sourceTitle || existing?.label || preset.title || "方案";
    const baseTitle = rawBase.replace(/\s*\|\s*v\d+$/, "").replace(/\s*（方案\s*\d+）$/, "");
    const variantNum = Object.keys(files).filter(k => !["file-v1", "saved-v1"].includes(k)).length + 2;
    const label = String(meta.name || `${baseTitle}（方案 ${variantNum}）`).replace(/\u00b7/g, " ").trim();
    if (source?.model?.model_version === "vnext-1") {
      source.model = {...source.model, id: "aircraft-" + crypto.randomUUID().slice(0, 8), name: label, revision: 1};
    } else if (source?.model) {
      source.model.name = label;
    }
    const isStandalone = meta.mode === "standalone";
    const parentId = isStandalone ? null : (existing?.libraryId || preset.baselineId || preset.id || selected);
    const parentName = isStandalone ? null : (existing?.label || preset.title || null);
    const persisted = await request("/api/library/aircraft", {
      name: label,
      domain_id: source.domain_id || preset.domain_id || "thermal_cabin",
      parent_id: parentId,
      parent_name: parentName,
      base_revision: existing?.revision ?? 1,
      revision: 1,
      change_summary: meta.changeSummary || (isStandalone ? "独立新机型" : "衍生改型"),
      project: serializeForLibrary(source),
    });
    const hydratedProject = persisted.project?.model?.model_version === "vnext-1"
      ? prepareProject(persisted.project, materialsCatalog)
      : persisted.project;
    const entry = {
      project: hydratedProject,
      preset,
      label: persisted.name || label,
      key: `lib-${persisted.id}`,
      libraryId: persisted.id,
      revision: persisted.revision ?? 1,
      baseRevision: persisted.base_revision ?? 1,
      parentId: persisted.parent_id ?? null,
      parentName: persisted.parent_name ?? null,
      changeSummary: persisted.change_summary ?? "",
      persisted: true,
      isUserAircraft: true,
    };
    setFiles(old => ({...old, [persisted.id]: entry}));
    activate(persisted.id, entry);
    requestRightTab("design");
    return entry;
  }

  /** Persist an in-place revision bump (vN -> vN+1) or create a persisted derived variant / standalone aircraft on disk.
   * Preserves active `sessionKey` when promoting from a built-in baseline so undo history stays intact.
   * @param {object} savedProject
   * @param {{revision?: number, sessionKey?: string, isBuiltInPreset?: boolean, mode?: "update"|"variant"|"standalone", name?: string, changeSummary?: string}} [meta] */
  async function saveActiveAircraft(savedProject, meta = {}) {
    const activeKey = meta.sessionKey || sessionKey;
    const existing = files[selected];
    const mode = meta.mode || (existing ? "update" : "variant");
    const rawName = meta.name || savedProject?.model?.name || savedProject?.name || existing?.label || preset?.title || "自定义机型";
    const cleanName = String(rawName).replace(/\u00b7/g, " ").trim();

    if (existing && mode === "update") {
      const rev = meta.revision ?? savedProject?.model?.revision ?? ((existing.revision ?? 1) + 1);
      const targetId = existing.libraryId || selected;
      const toPersist = structuredClone(savedProject);
      if (toPersist?.model) {
        toPersist.model.name = cleanName || existing.label;
        if (toPersist.model.model_version === "vnext-1") toPersist.model.revision = rev;
      }
      const record = await request(
        existing.libraryId ? `/api/library/aircraft/${encodeURIComponent(existing.libraryId)}` : "/api/library/aircraft",
        {
          ...(existing.libraryId ? {} : {id: targetId.replace(/[^A-Za-z0-9_.-]/g, "-")}),
          name: cleanName || existing.label,
          domain_id: toPersist.domain_id || preset?.domain_id || "thermal_cabin",
          parent_id: existing.parentId ?? null,
          parent_name: existing.parentName ?? null,
          base_revision: existing.baseRevision ?? 1,
          revision: rev,
          change_summary: meta.changeSummary || existing.changeSummary || "",
          project: serializeForLibrary(toPersist),
        },
        false,
        undefined,
        existing.libraryId ? "PUT" : "POST",
      );
      const hydratedProject = record.project?.model?.model_version === "vnext-1"
        ? prepareProject(record.project, materialsCatalog)
        : record.project;
      const updated = {
        ...existing,
        project: hydratedProject,
        label: record.name || cleanName || existing.label,
        libraryId: record.id,
        revision: record.revision ?? rev,
        changeSummary: record.change_summary ?? existing.changeSummary ?? "",
        persisted: true,
        isDraft: false,
        isUserAircraft: true,
      };
      setFiles(old => ({...old, [selected]: updated}));
      setSessions(old => ({...old, v2: {...old.v2, ...updated, id: selected, key: activeKey}}));
      return {ok: true, revision: updated.revision, project: hydratedProject, id: record.id};
    }

    // Create a new persisted derived variant or independent standalone aircraft on disk
    const matchedPreset = preset || await resolveManifest(savedProject);
    const label = meta.name
      ? cleanName
      : (cleanName.endsWith("改型") ? cleanName : `${cleanName} 改型`);
    const isStandalone = mode === "standalone";
    const parentId = isStandalone ? null : (existing?.libraryId || matchedPreset?.baselineId || matchedPreset?.id || selected);
    const parentName = isStandalone ? null : (existing?.label || matchedPreset?.title || null);
    const nextProject = structuredClone(savedProject);
    const targetRev = meta.revision ?? 1;
    if (nextProject?.model) {
      nextProject.model.name = label;
      if (nextProject.model.model_version === "vnext-1") {
        nextProject.model.id = "aircraft-" + crypto.randomUUID().slice(0, 8);
        nextProject.model.revision = targetRev;
      }
    }

    const record = await request("/api/library/aircraft", {
      name: label,
      domain_id: nextProject.domain_id || matchedPreset?.domain_id || "thermal_cabin",
      parent_id: parentId,
      parent_name: parentName,
      base_revision: existing?.revision ?? 1,
      revision: targetRev,
      change_summary: meta.changeSummary || (isStandalone ? "独立新机型" : "衍生改型"),
      project: serializeForLibrary(nextProject),
    });

    const hydratedProject = record.project?.model?.model_version === "vnext-1"
      ? prepareProject(record.project, materialsCatalog)
      : record.project;
    const entryId = record.id;
    const entry = {
      project: hydratedProject,
      preset: matchedPreset,
      label: record.name || label,
      key: activeKey,
      libraryId: record.id,
      revision: record.revision ?? targetRev,
      baseRevision: record.base_revision ?? 1,
      parentId: record.parent_id ?? null,
      parentName: record.parent_name ?? null,
      changeSummary: record.change_summary ?? "",
      persisted: true,
      isUserAircraft: true,
      derivedFrom: parentId,
    };
    if (!existing) promotedKeys.current.add(selected);
    deriveSeqRef.current += 1;
    selectedRef.current = entryId;
    setFiles(old => ({...old, [entryId]: entry}));
    setSelected(entryId);
    setSessions(old => ({...old, v2: {id: entryId, ...entry}}));
    return {ok: true, revision: entry.revision, project: hydratedProject, id: record.id};
  }

  /** Delete the active user-owned aircraft from disk and return to the primary baseline. */
  async function deleteActiveAircraft() {
    const existing = files[selected];
    if (!existing) return;
    if (existing.libraryId) {
      await request(`/api/library/aircraft/${encodeURIComponent(existing.libraryId)}`, undefined, false, undefined, "DELETE");
    }
    setFiles(old => {
      const next = {...old};
      delete next[selected];
      return next;
    });
    selectProjectById("v2");
  }

  /** Persist a reusable scenario pack under data/library/scenarios/ and expose it across compatible aircraft. @param {object} pack */
  async function persistScenarioPack(pack) {
    if (!pack?.scenarios?.length) return null;
    const saved = await request("/api/library/scenarios", {
      id: pack.id,
      name: pack.name,
      domain_id: pack.domain_id || preset?.domain_id || "thermal_cabin",
      source_aircraft_id: files[selected]?.libraryId || preset?.id || selected,
      scenarios: pack.scenarios,
    });
    setPersistedScenarioPacks(old => [saved, ...old.filter(item => item.id !== saved.id)]);
    return saved;
  }

  /** Upgrade a legacy v2 or non-vnext v3 baseline to a clean vnext-1 session via POST /api/aircraft/derive.
   * Assigns a fresh sessionKey so history starts from a clean vnext-1 baseline (empty past/future) and
   * cannot undo back into a legacy v2/v3 schema.
   * Guarded by `deriveSeqRef` + `expectedSelectedId` so switching aircraft while in flight discards stale results (R2-07).
   * @param {object} sourceProject @param {{sessionKey?: string, scenarioSetId?: string}} [meta]
   * @returns {Promise<{project: object, preset: object, sessionKey: string} | null>} */
  async function deriveActiveProjectToVNext(sourceProject, meta = {}) {
    return runGuardedDerivation({
      deriveSeqRef,
      getSelectedId: () => selectedRef.current,
      isStillValid: meta?.isSourceCurrent,
      derive: async (expectedSelectedId, isCurrent) => {
        const existing = files[expectedSelectedId];
        const baseName = String(
          sourceProject?.model?.name || sourceProject?.aircraft?.name || existing?.label || preset?.title || "自定义机型",
        ).replace(/\s*\|\s*v\d+$/i, "").trim();
        const data = await request("/api/aircraft/derive", {
          source_project: sourceProject,
          ...(baseName ? {name: baseName} : {}),
        });
        if (!isCurrent()) return null;
        const derived = prepareProject(data.project, data.materials);
        if (!derived.scenario_sets?.some(set => set.scenarios?.length)) {
          const fallbackSet = sharedScenarioLibraries.get(derived.domain_id || "thermal_cabin")?.[0];
          if (fallbackSet) {
            derived.scenario_sets = [{id: fallbackSet.id, name: fallbackSet.name, scenarios: structuredClone(fallbackSet.scenarios)}];
          }
        }
        const matchedPreset = await resolveManifest(derived);
        if (!isCurrent()) return null;
        const cleanName = String(derived.model?.name || baseName || "自定义机型").trim();
        const nextKey = "vnext-" + crypto.randomUUID();
        if (!existing) {
          const label = cleanName.endsWith("改型") ? cleanName : `${cleanName} 改型`;
          derived.model = {...derived.model, name: label, revision: 1};
          return {project: derived, preset: matchedPreset, sessionKey: nextKey, existing: null, label};
        }
        return {project: derived, preset: matchedPreset, sessionKey: nextKey, existing, label: cleanName || existing.label};
      },
      commit: ({project: derived, preset: matchedPreset, sessionKey: nextKey, existing, label}, expectedSelectedId) => {
        if (existing) {
          const updated = {
            ...existing,
            project: structuredClone(derived),
            preset: matchedPreset,
            label,
            key: nextKey,
            revision: derived.model?.revision ?? 1,
            isUserAircraft: true,
          };
          setFiles(old => ({...old, [expectedSelectedId]: updated}));
          setSessions(old => ({...old, v2: {...old.v2, ...updated, id: expectedSelectedId, key: nextKey}}));
          requestRightTab("design");
          return;
        }
        const entryId = "user-" + crypto.randomUUID();
        const entry = {
          project: structuredClone(derived),
          preset: matchedPreset,
          label,
          key: nextKey,
          revision: 1,
          isUserAircraft: true,
          derivedFrom: expectedSelectedId,
        };
        selectedRef.current = entryId;
        setFiles(old => ({...old, [entryId]: entry}));
        setSelected(entryId);
        setSessions(old => ({...old, v2: {id: entryId, ...entry}}));
        requestRightTab("design");
      },
    }).then((res) => (res ? {project: res.project, preset: res.preset, sessionKey: res.sessionKey} : null));
  }

  /** Offer the last saved snapshot separately from the unmodified classic example. @param {string|null} text @param {boolean} update */
  function offerSaved(text, update = false) {
    if (text) setFiles(old => (!update && old["saved-v1"] ? old
      : {...old, "saved-v1": {text, label: "上次保存的工程（经典模式）"}}));
  }

  /** Switch between live editors without resetting the other schema's selection or history. @param {string} id @param {object} [file] */
  function activate(id, file) {
    deriveSeqRef.current += 1;
    selectedRef.current = id;
    const version = ["v1", "file-v1", "saved-v1"].includes(id) ? "v1" : "v2";
    setOpenError("");
    setSelected(id);
    setSessions(old => ({...old, [version]: {id, ...file}}));
  }

  /** Validate the original text before touching the current editor. @param {File|object} file @param {string} [savedId] */
  async function openProject(file, savedId) {
    setOpening(true);
    setOpenError("");
    try {
      const {project} = await request("/api/open", {text: savedId ? file.text : await file.text()});
      const version = project.schema_version;
      if (![1, 2, 3].includes(version)) throw new Error("不支持的工程版本");
      const key = crypto.randomUUID();
      const id = savedId || (version === 1 ? "file-v1" : "file-v" + version + "/" + key);
      const label = projectName(project, file.name);
      let matchedPreset;
      if (version !== 1) {
        const matches = presets.filter(item => item.workflow.id === project.workflow.id && item.workflow.version === project.workflow.version
          && (version === 2 ? item.schema_version === 2 : item.domain_id === project.domain_id));
        matchedPreset = matches.find(item => item.default_project.model?.id === project.model?.id) || matches[0];
        if (!matchedPreset && version === 3) {
          const manifest = await request("/api/workflow/catalog", {project});
          matchedPreset = {...manifest, default_project: project, domain_id: project.domain_id};
        }
        if (!matchedPreset) throw new Error("未注册的工作流 " + project.workflow.id);
      }
      const entry = {project, preset: matchedPreset, label, key, revision: project.model?.revision ?? 1};
      setFiles(old => ({...old, [id]: entry}));
      activate(id, entry);
    } catch (cause) {
      setOpenError("打开工程失败：" + cause.message);
    } finally {
      setOpening(false);
    }
  }

  const catalogPresets = presets.some(item => item.catalog_role)
    ? presets.filter(item => item.catalog_role === "aircraft_baseline")
    : presets;
  const workflowFiles = Object.fromEntries(Object.entries(files).filter(([id]) => !["file-v1", "saved-v1"].includes(id)));
  const projectOptions = [
    ...presets.map(item => ({value: item.key, label: item.title})),
    {value: "v1", label: "Challenger 3500 演示机（经典模式）"},
    ...Object.entries(files).map(([id, file]) => ({value: id, label: file.label})),
  ];

  useEffect(() => {
    const title = projectOptions.find(item => item.value === selected)?.label;
    if (title) document.title = title + " — 计算工作台";
  }, [selected, presets, files]);

  /** Collect compatible public & persisted scenario libraries grouped by domain so models can cross-apply envelopes safely. */
  const sharedScenarioLibraries = React.useMemo(() => {
    const byDomain = new Map();
    const seen = new Set();
    for (const pack of persistedScenarioPacks) {
      const domainId = pack.domain_id || "thermal_cabin";
      const key = `${domainId}::${pack.id}`;
      if (seen.has(key) || !pack.scenarios?.length) continue;
      seen.add(key);
      if (!byDomain.has(domainId)) byDomain.set(domainId, []);
      byDomain.get(domainId).push({
        id: pack.id,
        name: pack.name,
        scenarios: pack.scenarios,
        sourceTitle: "已存工况库",
        persisted: true,
        domainId,
      });
    }
    for (const item of catalogPresets) {
      const domainId = item.domain_id || "thermal_cabin";
      const sets = item.default_project?.scenario_sets ?? [];
      for (const set of sets) {
        const key = `${domainId}::${set.id}`;
        if (seen.has(key) || !set.scenarios?.length) continue;
        seen.add(key);
        if (!byDomain.has(domainId)) byDomain.set(domainId, []);
        byDomain.get(domainId).push({
          ...set,
          sourceTitle: item.title,
          domainId,
        });
      }
    }
    return byDomain;
  }, [catalogPresets, persistedScenarioPacks]);

  /** Resolve a matching workflow manifest for a v3/vNext project without hardcoding preset IDs. @param {object} project */
  async function resolveManifest(project) {
    const matches = presets.filter(item => item.workflow?.id === project.workflow?.id
      && item.workflow?.version === project.workflow?.version
      && (project.schema_version === 2 ? item.schema_version === 2 : item.domain_id === project.domain_id));
    let matched = matches.find(item => item.default_project?.model?.id === project.model?.id) || matches[0];
    if (!matched && project.schema_version === 3) {
      const manifest = await request("/api/workflow/catalog", {project});
      matched = {...manifest, default_project: project, domain_id: project.domain_id};
    }
    if (!matched) throw new Error("未注册的工作流 " + (project.workflow?.id || ""));
    return matched;
  }

  /** Create a blank or baseline-derived aircraft and land directly inside the main workbench on right-pane 机体设计.
   * @param {string} source @param {string} customName */
  async function startCreateAircraft(source, customName) {
    setOpening(true);
    setCreateError("");
    try {
      const baseline = catalogPresets.find(item => item.id === source);
      const data = source === "blank"
        ? await request("/api/aircraft/blank", customName ? {name: customName} : {})
        : await request("/api/aircraft/derive", {baseline_id: source, ...(customName ? {name: customName} : {})});
      const created = prepareProject(data.project, data.materials);
      if (!created.scenario_sets?.some(set => set.scenarios?.length)) {
        const fallbackSet = sharedScenarioLibraries.get(created.domain_id || "thermal_cabin")?.[0];
        created.scenario_sets = fallbackSet
          ? [{id: fallbackSet.id, name: fallbackSet.name, scenarios: structuredClone(fallbackSet.scenarios)}]
          : [{id: "default", name: "自定义工况", scenarios: []}];
      }
      const matchedPreset = await resolveManifest(created);
      const freshKey = crypto.randomUUID();
      const label = String(created.model?.name || customName || (source === "blank" ? "新建机型" : (baseline?.title || source) + " 改型")).replace(/\u00b7/g, " ").trim();
      if (created.model) created.model.name = label;
      const savedRecord = await request("/api/library/aircraft", {
        name: label,
        domain_id: created.domain_id || "thermal_cabin",
        parent_id: source === "blank" ? null : source,
        parent_name: source === "blank" ? null : (baseline?.title || null),
        base_revision: 1,
        revision: created.model?.revision ?? 1,
        change_summary: source === "blank" ? "空白新建" : "基于内置模板新建",
        project: serializeForLibrary(created),
      }).catch(() => null);
      const entryId = savedRecord?.id || ("custom-" + crypto.randomUUID());
      const hydrated = savedRecord?.project?.model?.model_version === "vnext-1"
        ? prepareProject(savedRecord.project, data.materials || materialsCatalog)
        : created;
      const entry = {
        project: hydrated,
        preset: matchedPreset,
        label: savedRecord?.name || label,
        key: savedRecord ? `lib-${savedRecord.id}` : freshKey,
        libraryId: savedRecord?.id ?? null,
        revision: savedRecord?.revision ?? created.model?.revision ?? 1,
        baseRevision: 1,
        parentId: savedRecord?.parent_id ?? (source === "blank" ? null : source),
        parentName: savedRecord?.parent_name ?? (source === "blank" ? null : (baseline?.title || null)),
        changeSummary: savedRecord?.change_summary ?? (source === "blank" ? "空白新建" : "基于内置模板新建"),
        persisted: Boolean(savedRecord),
        isUserAircraft: true,
      };
      setCreateDialogOpen(false);
      setFiles(old => ({...old, [entryId]: entry}));
      activate(entryId, entry);
      requestRightTab("design");
    } catch (cause) {
      setCreateError(cause.message);
    } finally {
      setOpening(false);
    }
  }

  /** Jump straight to inline right-pane 机体设计 for any fleet item without launching a separate fullscreen editor.
   * @param {string} key */
  function editAircraftByKey(key) {
    const targetKey = key || selected;
    if (targetKey && targetKey !== selected) {
      selectProjectById(targetKey);
    }
    requestRightTab("design");
  }

  /** Switch to any catalog preset, classic workspace, or opened file without losing unsaved drafts. @param {string} id */
  function selectProjectById(id) {
    const targetSession = sessions[["v1", "file-v1", "saved-v1"].includes(id) ? "v1" : "v2"];
    if (targetSession?.id === id) activate(id, targetSession);
    else if (files[id]?.text) openProject(files[id], id);
    else if (!files[id] && promotedKeys.current.has(id)) {
      activate(id, {key: `${id}::fresh-${crypto.randomUUID().slice(0, 8)}`});
    } else activate(id, files[id]);
  }

  // Keep only a single built-in locked baseline per domain in FleetRail (all 5 templates remain in CreateAircraftDialog).
  const fleetRailPresets = React.useMemo(() => {
    const seenDomain = new Set();
    return catalogPresets.filter(item => {
      const domain = item.domain_id || "thermal_cabin";
      if (seenDomain.has(domain)) return false;
      seenDomain.add(domain);
      return true;
    });
  }, [catalogPresets]);

  const fleetActionsRef = useRef({});
  fleetActionsRef.current = {
    selectProjectById,
    editAircraftByKey,
    cloneActiveProject,
    selected,
  };

  const fleetCallbacks = React.useMemo(() => ({
    onSelect: (id) => fleetActionsRef.current.selectProjectById(id),
    onEnterCases: (id) => {
      if (id && id !== fleetActionsRef.current.selected) fleetActionsRef.current.selectProjectById(id);
    },
    onCreateAircraft: () => { setCreateError(""); setCreateDialogOpen(true); },
    onEditAircraft: (key) => fleetActionsRef.current.editAircraftByKey(key),
    onClone: () => fleetActionsRef.current.cloneActiveProject(),
    onOpenFile: () => fileControl.current?.click(),
    getSilhouette: (item) => getDomainUI(item?.domain_id)?.catalogSilhouette?.(item) ?? null,
    getBreakdown: (item, summary) => getDomainUI(item?.domain_id)?.catalogBreakdown?.(item, summary) ?? null,
  }), []);

  const fleetCatalog = React.useMemo(() => ({
    presets: fleetRailPresets,
    files: workflowFiles,
    selectedId: selected,
    disabled: opening,
    sessionSummaries,
    ...fleetCallbacks,
  }), [fleetRailPresets, workflowFiles, selected, opening, sessionSummaries, fleetCallbacks]);

  const projectTools = <div className="project-tools">
    <LayoutGrid className="project-plane" size={26} aria-hidden="true"/>
    <WorkflowSelect data-testid="project-switcher" aria-label="切换工程" className="project-switcher-select"
      value={selected} disabled={opening} options={projectOptions}
      onChange={selectProjectById}/>
    <AppTooltip label="打开本地工程 JSON" side="bottom">
      <Button variant="ghost" size="sm" type="button" id="open-project" className="button" aria-label="打开工程" disabled={opening}
        onClick={() => fileControl.current.click()}><FolderOpen size={14}/><span>打开</span></Button>
    </AppTooltip>
  </div>;

  return <>
    <Input type="file" id="project-file" ref={fileControl} accept=".json,application/json" hidden onChange={event => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) openProject(file);
    }}/>
    {preset && <WorkflowWorkbench
      key={sessionKey}
      sessionKey={sessionKey}
      sessions={workflowSessions}
      sharedScenarioLibraries={sharedScenarioLibraries}
      onSummaryChange={updateSessionSummary}
      savedRevision={session.revision ?? session.project?.model?.revision ?? 1}
      isBuiltInPreset={isBuiltInPreset}
      onSaveAircraft={saveActiveAircraft}
      onSaveAsAircraft={cloneActiveProject}
      onDeleteAircraft={!isBuiltInPreset && files[selected] ? deleteActiveAircraft : null}
      onPersistScenarioPack={persistScenarioPack}
      onDeriveToVNext={deriveActiveProjectToVNext}
      focusRightTab={focusRightTab}
      active={!classic}
      initialProject={session.project}
      preset={preset}
      fleetCatalog={fleetCatalog}
    />}
    {sessions.v1 && <ClassicWorkbench key={sessions.v1.key || "v1"} active={classic}
      initialProject={sessions.v1.project} projectTools={projectTools} onStored={offerSaved}/>}
    <CreateAircraftDialog open={createDialogOpen} baselines={catalogPresets} busy={opening} error={createError}
      onClose={() => setCreateDialogOpen(false)} onPick={startCreateAircraft}/>
    {openError && <div className="project-message is-error" role="alert">{openError}
      <Button variant="ghost" size="sm" type="button" onClick={() => setOpenError("")}>关闭</Button></div>}
  </>;
}

createRoot(document.getElementById("root")).render(
  <ThemeProvider defaultTheme="bauhaus-light">
    <TooltipProvider delayDuration={320} skipDelayDuration={200} disableHoverableContent><App /></TooltipProvider>
  </ThemeProvider>
);
