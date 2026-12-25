import React, {useEffect, useMemo, useState} from "react";
import {ArrowRight, ChevronRight, Columns3, Cpu, Layers, Plus, Ruler, SlidersHorizontal, SquareStack, Thermometer, Trash2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Switch} from "@/components/ui/switch";
import {SlidingTabContainer} from "../../workflow/TabsBar";
import {MathSymbol} from "../../workflow/MathSymbol";
import {formatValue} from "../../workflow/values";
import {displayLabel} from "../production/fleetModel";
import {writeBinding} from "../forms/bindings";

const EDITOR_SECTIONS = [
  ["overview", "参数总览", SlidersHorizontal],
  ["geometry", "机身几何", Ruler],
  ["layer_stack", "壁面层栈", Layers],
  ["floor", "地板结构", SquareStack],
];

const MODEL_FIELD_SYMBOLS = {
  area_m2: "A",
  surface_area_m2: "A",
  h_ext_w_m2_k: "h_{\\mathrm{ext}}",
  h_int_w_m2_k: "h_{\\mathrm{int}}",
  inside_h_w_m2_k: "h_{\\mathrm{int}}",
  outside_h_w_m2_k: "h_{\\mathrm{ext}}",
  window_u_w_m2_k: "U_{\\mathrm{glz}}",
  solar_irradiance_w_m2: "q_{\\mathrm{s}}",
  thickness_m: "\\delta",
  conductivity_w_m_k: "\\lambda",
  power_w: "P",
  duty_factor: "\\eta",
  ambient_c: "T_{\\mathrm{amb}}",
  target_c: "T_{\\mathrm{set}}",
};

/** Clean fallback label without exposing raw snake_case identifiers. @param {string} text @param {string} fallback */
function safeLabel(text, fallback = "") {
  const raw = String(text ?? "").trim();
  if (!raw || /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i.test(raw)) return fallback;
  return displayLabel(raw);
}

/** Format a numeric value cleanly for display cells. @param {number} value @param {number} [digits] */
function numText(value, digits = 2) {
  return Number.isFinite(value) ? formatValue(value, digits) : "—";
}

/** Render one clean engineering parameter row styled identically to the v2 ParameterPanel. @param {object} props */
function ParamRow({label, symbol, value, unit, onEdit, min, max, step = "any", disabled = false, scale = 1, actionLabel, onAction}) {
  const [draft, setDraft] = useState(null);
  const shown = draft != null ? draft : (Number.isFinite(value) ? String(Number((value * scale).toFixed(4))) : "");

  /** Commit a validated numeric input edit. */
  function commit() {
    if (draft == null) return;
    const raw = draft.trim();
    setDraft(null);
    if (!raw) return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const si = parsed / scale;
    if ((min != null && si < min) || (max != null && si > max)) return;
    onEdit?.(si);
  }

  return <div className="up-row">
    <div className="up-label">
      <span className="up-name">{label}</span>
      {symbol && <span className="up-sym"><MathSymbol text={symbol}/></span>}
    </div>
    <div className="up-control">
      {onEdit ? <>
        <Input
          type="number"
          step={step}
          aria-label={label}
          className="up-num-input"
          disabled={disabled}
          value={shown}
          onChange={event => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === "Enter") { event.currentTarget.blur(); }
            if (event.key === "Escape") { setDraft(null); event.currentTarget.blur(); }
          }}
        />
        {unit && <span className="up-unit">{unit}</span>}
      </> : <>
        <strong className="up-readonly">{value}{unit ? ` ${unit}` : ""}</strong>
        {actionLabel && onAction && <Button type="button" variant="ghost" size="xs" className="up-jump" onClick={onAction}>
          <span>{actionLabel}</span><ChevronRight size={13}/>
        </Button>}
      </>}
    </div>
  </div>;
}

/** Human-friendly grouped overview for v3 parametric thermal cabin models with 1-click drill-down into visual editors. @param {object} props */
function ParametricCabinOverview({project, resolved, busy, onChange, onOpenSection}) {
  const model = project?.model ?? {};
  const frames = resolved?.frames ?? model.frames ?? [];
  const segments = model.segments ?? [];
  const zones = model.zones ?? [];
  const stacks = model.layer_stacks ?? [];
  const windows = model.windows ?? [];
  const floors = model.floors ?? [];
  const bulkheads = model.bulkheads ?? [];
  const meta = model.metadata ?? {};

  const totalLength = useMemo(() => {
    const xs = frames.map(f => f.x_m).filter(Number.isFinite);
    if (xs.length >= 2) return Math.max(...xs) - Math.min(...xs);
    const lens = Object.values(resolved?.segment_lengths_m ?? {}).filter(Number.isFinite);
    return lens.length ? lens.reduce((a, b) => a + b, 0) : null;
  }, [frames, resolved]);

  const totalWindowPanes = windows.reduce((sum, w) => sum + (Number(w.count) || 0), 0);
  const totalWindowArea = windows.reduce((sum, w) => sum + (Number(w.count) || 0) * (Number(w.area_m2) || 0), 0);
  const floorEnabled = model.project_floor_enabled !== false;
  const activeFloors = floors.filter(floor => floorEnabled && floor.project_floor_enabled !== false &&
    floor.segment_floor_enabled !== false && floor.branch_enabled !== false &&
    segments.find(segment => segment.id === floor.segment_id)?.floor_enabled !== false);

  /** Patch model metadata cleanly through immutable project updates. @param {string} key @param {unknown} val */
  function patchMeta(key, val) {
    onChange({...project, model: {...model, metadata: {...meta, [key]: val}}});
  }

  /** Patch one zone's design temperature. @param {string} zoneId @param {number} val */
  function patchZoneTemp(zoneId, val) {
    const nextZones = zones.map(z => z.id === zoneId ? {...z, cabin_temperature_c: val} : z);
    onChange({...project, model: {...model, zones: nextZones}});
  }

  return <div className="up-groups" data-testid="parametric-overview">
    <section className="up-card">
      <header className="up-card-head">
        <div><Columns3 size={14}/><strong>机身构型与温区</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" onClick={() => onOpenSection("geometry")}>
          <span>几何标尺与站位</span><ArrowRight size={13}/>
        </Button>
      </header>
      <div className="up-rows">
        <ParamRow label="隔框总数" symbol="N_{\mathrm{fr}}" value={`${frames.length} 框`}/>
        <ParamRow label="承压舱段总长" symbol="L_{\mathrm{fus}}" value={totalLength != null ? numText(totalLength, 2) : "—"} unit={totalLength != null ? "m" : ""}/>
        <ParamRow label="温区数量" value={zones.length} unit="个"/>
        <ParamRow label="舱段数量" value={segments.length} unit="段"/>
        {zones.map((zone, idx) => <ParamRow
          key={zone.id}
          label={`${safeLabel(zone.name, `温区 ${idx + 1}`)}设计温度`}
          symbol={`T_{\\mathrm{z${idx + 1}}}`}
          value={zone.cabin_temperature_c ?? 24}
          unit="°C"
          min={-80}
          max={120}
          disabled={busy}
          onEdit={val => patchZoneTemp(zone.id, val)}
        />)}
      </div>
    </section>

    <section className="up-card">
      <header className="up-card-head">
        <div><Layers size={14}/><strong>围护壁面与层栈</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" onClick={() => onOpenSection("layer_stack")}>
          <span>层栈剖面与气隙</span><ArrowRight size={13}/>
        </Button>
      </header>
      <div className="up-rows">
        <ParamRow label="壁面层栈数量" value={`${stacks.length} 组`}/>
        {stacks.slice(0, 4).map((stack, idx) => {
          const ins = (stack.layers ?? []).find(l => l.kind === "insulation" && l.enabled !== false);
          const clearance = stack.net_clearance_m;
          return <ParamRow
            key={stack.id}
            label={safeLabel(stack.name, `壁面层栈 ${idx + 1}`)}
            symbol={ins ? "\\delta_{\\mathrm{ins}}" : "H"}
            value={ins && Number.isFinite(ins.thickness_m)
              ? `隔热 ${numText(ins.thickness_m * 1000, 1)} mm`
              : (Number.isFinite(clearance) ? `净空 ${numText(clearance * 1000, 1)} mm` : `${(stack.layers ?? []).length} 层`)}
            actionLabel="剖面"
            onAction={() => onOpenSection("layer_stack")}
          />;
        })}
        <ParamRow
          label="内表面对流换热系数"
          symbol="h_{\mathrm{int}}"
          value={meta.inside_h_w_m2_k ?? 12.354}
          unit="W/(m² K)"
          min={0.1}
          max={500}
          disabled={busy}
          onEdit={val => patchMeta("inside_h_w_m2_k", val)}
        />
      </div>
    </section>

    <section className="up-card">
      <header className="up-card-head">
        <div><SquareStack size={14}/><strong>气密地板与端隔板</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" onClick={() => onOpenSection("floor")}>
          <span>地板双通道剖面</span><ArrowRight size={13}/>
        </Button>
      </header>
      <div className="up-rows">
        <div className="up-row">
          <div className="up-label"><span className="up-name">全局气密地板开关</span></div>
          <div className="up-control">
            <span className="up-status-text">{floorEnabled ? "已启用" : "已停用"}</span>
            <Switch aria-label="全局气密地板开关" checked={floorEnabled} disabled={busy}
              onCheckedChange={checked => onChange({...project, model: {...model, project_floor_enabled: checked}})}/>
          </div>
        </div>
        <ParamRow label="气密地板" value={`已启用 ${activeFloors.length} 处`}/>
        <ParamRow label="压力隔框与隔板" value={`${bulkheads.length} 处`} actionLabel="编辑" onAction={() => onOpenSection("geometry")}/>
      </div>
    </section>

    <section className="up-card">
      <header className="up-card-head">
        <div><Thermometer size={14}/><strong>透明面与太阳辐射</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" onClick={() => onOpenSection("geometry")}>
          <span>管理透明面</span><ArrowRight size={13}/>
        </Button>
      </header>
      <div className="up-rows">
        <ParamRow label="透明面总片数" symbol="N_{\mathrm{glz}}" value={`${totalWindowPanes} 片`}/>
        <ParamRow label="透明面总面积" symbol="A_{\mathrm{glz}}" value={numText(totalWindowArea, 2)} unit="m²"/>
        <ParamRow
          label="透明面默认传热系数"
          symbol="U_{\mathrm{glz}}"
          value={meta.window_u_w_m2_k ?? 3.0}
          unit="W/(m² K)"
          min={0.05}
          max={100}
          disabled={busy}
          onEdit={val => patchMeta("window_u_w_m2_k", val)}
        />
        <ParamRow
          label="默认太阳辐照强度"
          symbol="q_{\mathrm{s}}"
          value={meta.solar_irradiance_w_m2 ?? 0}
          unit="W/m²"
          min={0}
          max={2500}
          disabled={busy}
          onEdit={val => patchMeta("solar_irradiance_w_m2", val)}
        />
      </div>
    </section>
  </div>;
}

/** Clean physical-group parameter cards for schema-driven domains (e.g. Equipment Bay) without raw ID tables. @param {object} props */
function StructuredDomainOverview({project, catalog, busy, onChange}) {
  const model = project?.model ?? {};
  const modelFields = catalog?.model_fields ?? [];
  const devices = Array.isArray(model.devices) ? model.devices : [];
  const layers = Array.isArray(model.layers) ? model.layers : [];
  const hasDevices = devices.length > 0 || catalog?.entity_schemas?.some(s => s.id === "devices");
  const hasLayers = layers.length > 0 || catalog?.entity_schemas?.some(s => s.id === "layers");

  /** Patch one item inside a model array immutably. @param {string} key @param {number} index @param {object} patch */
  function patchCollection(key, index, patch) {
    const list = Array.isArray(model[key]) ? model[key] : [];
    const next = list.map((item, i) => i === index ? {...item, ...patch} : item);
    onChange({...project, model: {...model, [key]: next}});
  }

  /** Append a clean item to a collection. @param {string} key @param {object} item */
  function addCollection(key, item) {
    const list = Array.isArray(model[key]) ? model[key] : [];
    onChange({...project, model: {...model, [key]: [...list, item]}});
  }

  /** Remove one item while keeping at least one valid entry. @param {string} key @param {number} index */
  function removeCollection(key, index) {
    const list = Array.isArray(model[key]) ? model[key] : [];
    if (list.length <= 1) return;
    onChange({...project, model: {...model, [key]: list.filter((_, i) => i !== index)}});
  }

  return <div className="up-groups" data-testid="structured-domain-params">
    {modelFields.length > 0 && <section className="up-card">
      <header className="up-card-head">
        <div><Thermometer size={14}/><strong>外壳几何与表面换热</strong></div>
      </header>
      <div className="up-rows">
        {modelFields.map(field => {
          const val = model[field.binding?.field ?? field.name];
          return <ParamRow
            key={field.name}
            label={safeLabel(field.label, "参数")}
            symbol={field.symbol || MODEL_FIELD_SYMBOLS[field.name] || ""}
            value={val}
            unit={field.unit || ""}
            min={field.min}
            max={field.max}
            disabled={busy}
            onEdit={nextVal => onChange(writeBinding(project, field.binding, nextVal))}
          />;
        })}
      </div>
    </section>}

    {hasLayers && <section className="up-card">
      <header className="up-card-head">
        <div><Layers size={14}/><strong>壁面分层材料</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" disabled={busy}
          onClick={() => addCollection("layers", {
            id: `layer-${layers.length + 1}`,
            name: `材料层 ${layers.length + 1}`,
            thickness_m: 0.01,
            conductivity_w_m_k: 0.04,
          })}>
          <Plus size={13}/><span>新增材料层</span>
        </Button>
      </header>
      <div className="up-entity-cards">
        {layers.map((layer, index) => <div className="up-subcard" key={layer.id || index} data-entity={layer.id}>
          <div className="up-subcard-head">
            <Input
              aria-label={`材料层 ${index + 1} 名称`}
              className="up-inline-title"
              disabled={busy}
              value={safeLabel(layer.name, `材料层 ${index + 1}`)}
              onChange={event => patchCollection("layers", index, {name: event.target.value})}
            />
            {layers.length > 1 && <Button type="button" variant="ghost" size="icon-xs" aria-label="删除材料层" disabled={busy}
              onClick={() => removeCollection("layers", index)}><Trash2 size={13}/></Button>}
          </div>
          <div className="up-rows">
            <ParamRow label="层厚度" symbol="\delta" value={layer.thickness_m} scale={1000} unit="mm" min={1e-6} disabled={busy}
              onEdit={val => patchCollection("layers", index, {thickness_m: val})}/>
            <ParamRow label="导热系数" symbol="\lambda" value={layer.conductivity_w_m_k} unit="W/(m K)" min={1e-6} disabled={busy}
              onEdit={val => patchCollection("layers", index, {conductivity_w_m_k: val})}/>
          </div>
        </div>)}
      </div>
    </section>}

    {hasDevices && <section className="up-card">
      <header className="up-card-head">
        <div><Cpu size={14}/><strong>内部电子设备</strong></div>
        <Button type="button" variant="ghost" size="xs" className="up-card-action" disabled={busy}
          onClick={() => addCollection("devices", {
            id: `dev-${devices.length + 1}`,
            name: `设备 ${devices.length + 1}`,
            power_w: 50,
            duty_factor: 1.0,
          })}>
          <Plus size={13}/><span>新增设备</span>
        </Button>
      </header>
      <div className="up-entity-cards">
        {devices.map((dev, index) => <div className="up-subcard" key={dev.id || index} data-entity={dev.id}>
          <div className="up-subcard-head">
            <Input
              aria-label={`设备 ${index + 1} 名称`}
              className="up-inline-title"
              disabled={busy}
              value={safeLabel(dev.name, `设备 ${index + 1}`)}
              onChange={event => patchCollection("devices", index, {name: event.target.value})}
            />
            {devices.length > 1 && <Button type="button" variant="ghost" size="icon-xs" aria-label="删除设备" disabled={busy}
              onClick={() => removeCollection("devices", index)}><Trash2 size={13}/></Button>}
          </div>
          <div className="up-rows">
            <ParamRow label="额定功耗" symbol="P" value={dev.power_w} unit="W" min={0} disabled={busy}
              onEdit={val => patchCollection("devices", index, {power_w: val})}/>
            <ParamRow label="负载系数" symbol="\eta" value={dev.duty_factor} unit="" min={0} max={1} disabled={busy}
              onEdit={val => patchCollection("devices", index, {duty_factor: val})}/>
          </div>
        </div>)}
      </div>
    </section>}
  </div>;
}

/**
 * Unified parameter workspace for v3 parametric cabin and schema-driven domains inside the single 4-tab Dock.
 * Keeps a calm physical parameter overview first and reveals visual editors progressively on demand.
 * @param {object} props
 */
export function UnifiedModelParameters({project, catalog, resolved, current, busy, editors = {}, navigation, onChange}) {
  const availableEditors = EDITOR_SECTIONS.filter(([id]) => id === "overview" || editors[id]);
  const hasVisualEditors = availableEditors.length > 1;
  const [section, setSection] = useState("overview");

  useEffect(() => {
    if (!navigation?.editorSection) return;
    if (navigation.editorSection === "overview" || editors[navigation.editorSection]) {
      setSection(navigation.editorSection);
    }
  }, [navigation, editors]);

  const activeSection = section === "overview" || editors[section] ? section : "overview";
  const ActiveEditor = activeSection !== "overview" ? editors[activeSection] : null;

  return <div className="up-root" data-testid="unified-model-parameters">
    {hasVisualEditors && <div className="up-section-bar">
      <SlidingTabContainer activeKey={activeSection} variant="pill" className="up-section-pills" role="group" aria-label="参数视图切换">
        {availableEditors.map(([id, title, Icon]) => <Button
          key={id}
          type="button"
          variant="ghost"
          size="sm"
          className="up-section-tab"
          data-entity-editor={id !== "overview" ? id : undefined}
          data-param-section={id}
          aria-pressed={activeSection === id}
          onClick={() => setSection(id)}
        >
          <Icon size={13}/><span>{title}</span>
        </Button>)}
      </SlidingTabContainer>
    </div>}

    <div className="up-scroll">
      {ActiveEditor ? <div className="up-editor-wrap" data-editor-panel={activeSection}>
        <ActiveEditor
          project={project}
          catalog={catalog}
          resolved={resolved}
          busy={busy}
          activeCase={current}
          onChangeModel={model => onChange({...project, model})}
        />
      </div> : hasVisualEditors ? <ParametricCabinOverview
        project={project}
        resolved={resolved}
        busy={busy}
        onChange={onChange}
        onOpenSection={setSection}
      /> : <StructuredDomainOverview
        project={project}
        catalog={catalog}
        busy={busy}
        onChange={onChange}
      />}
    </div>
  </div>;
}
