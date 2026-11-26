import React, {useState} from "react";
import {Plus, Trash2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from "@/components/ui/card";
import {Checkbox} from "@/components/ui/checkbox";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Choice, Disclosure} from "./controls";
import {blank, locate, OPTIONS, specFor} from "./model";

/** Edit one label and scalar with the case or schema field's stable identifier. */
function Scalar({value, spec, field, required, onChange}) {
  const id = "input-" + field.map((part) => encodeURIComponent(part)).join("-");
  const numeric = ["integer", "number"].includes(spec.type);
  const action = (event) => {
    const text = event.currentTarget.value;
    onChange(text ? numeric ? event.currentTarget.valueAsNumber : text : required ? "" : undefined);
  };
  return <div className="grid min-w-0 gap-1.5">
    <Label htmlFor={id}>{spec.title || field.at(-1)}{required && " *"}</Label>
    {spec.enum
      ? <Choice id={id} name={String(field.at(-1))} value={value ?? (required ? "" : "__inherit__")}
          placeholder="请选择" options={[
            ...(!required ? [["__inherit__", "沿用默认值"]] : []),
            ...spec.enum.map((option) => [option, OPTIONS[option] || option]),
          ]} onChange={(selected) => onChange(selected === "__inherit__" ? undefined : selected)} />
      : <Input id={id} name={field.at(-1)} title={String(field.at(-1))} type={numeric ? "number" : "text"}
          min={spec.minimum} max={spec.maximum} step={spec.type === "integer" ? "1" : "any"}
          value={value ?? ""} placeholder={spec.default === undefined ? undefined : String(spec.default)}
          onChange={action} />}
  </div>;
}

/** Filter air-gap fields by physical branch, preserving supplied options in the schema. */
function layerKeys(value) {
  return [
    "type", "name", "thickness_m", "conductivity_w_m_k",
    ...(value.type === "gap" ? [
      "emissivity_hot", "emissivity_cold", "mode",
      ...(value.mode === "fixed" ? ["fixed_h_w_m2_k"] : []),
      ...(value.mode === "correlation" ? ["orientation", "height_m", "nu_m2_s"] : []),
    ] : []),
  ];
}

/**
 * Display an editable ordered layer or geometry list.
 * @param {object} props The bound editor, array path, entries and resolved array schema.
 * @returns {React.JSX.Element} An array with add and remove controls.
 */
function ArrayFields({editor, field, value = [], spec}) {
  const entrySpec = specFor(editor.schema, spec.items);
  const put = (next) => editor.change(field, next);
  return <fieldset className="col-span-full min-w-0 rounded-lg border bg-muted/25 px-3 pb-3">
    <legend className="px-1 text-xs font-semibold">{spec.title}</legend>
    {entrySpec.type === "object" ? (
      <div className="grid gap-2" key={field.join(".")}>
        {value.map((entry, index) => (
          <Disclosure key={index} defaultOpen={value.length === 1}
              title={entry.name || entry.label || entry.id || entrySpec.title + " " + (index + 1)}>
              {entrySpec === editor.schema.$defs.glazing
                ? <GlazingFields editor={editor} field={[...field, index]} entry={entry} spec={entrySpec} />
                : <ObjectFields editor={editor} field={[...field, index]} spec={entrySpec}
                  keys={entrySpec === editor.schema.$defs.layer ? layerKeys(entry) : undefined} />}
              {value.length > (spec.minItems || 0) && (
                <Button variant="ghost" size="sm" className="mt-2 text-destructive"
                    onClick={() => put(value.filter((_, row) => index !== row))}><Trash2 /> 移除此条</Button>
              )}
          </Disclosure>
        ))}
      </div>
    ) : (
      <div className="grid gap-2">
        {value.map((entry, index) => (
          <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-1">
            <Scalar spec={entrySpec} field={[...field, index]} value={entry} required
                onChange={(next) => editor.change([...field, index], next)} />
            {value.length > (spec.minItems || 0) && (
              <Button variant="ghost" size="icon" aria-label="移除条目"
                  onClick={() => put(value.filter((_, row) => index !== row))}><Trash2 /></Button>
            )}
          </div>
        ))}
      </div>
    )}
    {value.length < (spec.maxItems ?? Infinity) && (
      <Button variant="outline" size="sm" className="mt-2"
          onClick={() => put([...value, blank(editor.schema, spec.items)])}><Plus /> 添加{entrySpec.title || "条目"}</Button>
    )}
  </fieldset>;
}

/** Toggle fin families independently while retaining the dimensions of saved groups. */
function FinFields({editor, field, value = []}) {
  const spec = editor.schema.$defs.fin;
  const set = (next) => editor.change(field, next);
  const standard = ["隔框", "长桁"];
  const groups = [
    ...standard.map((name) => ({name, index: value.findIndex((entry) => entry.name === name)})),
    ...value.flatMap((entry, index) => (
      standard.includes(entry.name) && value.findIndex((item) => item.name === entry.name) === index
        ? [] : [{name: entry.name, index}]
    )),
  ];
  /** Apply one inclusion choice without discarding valid, saved fin dimensions. */
  function toggle(name, index, checked) {
    if (index < 0) {
      if (checked) set([...value, {...blank(editor.schema, spec), name, enabled: true}]);
      return;
    }
    const entry = value[index];
    const incomplete = spec.required.some((key) => entry[key] === "" || entry[key] === undefined);
    set(!checked && incomplete
      ? value.filter((_, position) => position !== index)
      : value.map((item, position) => position === index ? {...item, enabled: checked} : item));
  }
  return <fieldset className="col-span-full min-w-0 rounded-lg border bg-muted/25 px-3 pb-3">
    <legend className="px-1 text-xs font-semibold">框桁类型</legend>
    <div className="grid gap-2">
      {groups.map(({name, index}, order) => {
        const fin = value[index];
        const checked = Boolean(fin && fin.enabled !== false);
        const id = "fin-" + field.join("-") + "-" + order;
        return <div key={id} className="grid gap-2 rounded-lg border bg-card p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Checkbox id={id} checked={checked} onCheckedChange={(state) => toggle(name, index, state === true)} />
              <Label htmlFor={id}>{name || "自定义框桁"}</Label>
            </div>
            {checked && <span className="font-mono text-xs text-muted-foreground">{fin.count} 件</span>}
          </div>
          {checked && <Disclosure title={name ? name + "尺寸" : "自定义参数"} defaultOpen={fin.thickness_m === ""}
              action="编辑尺寸" closeAction="收起尺寸" className="bg-muted/30">
            <ObjectFields editor={editor} field={[...field, index]} spec={spec} keys={
              Object.keys(spec.properties).filter((key) => key !== "enabled" && (key !== "name" || !standard.includes(name)))
            } />
          </Disclosure>}
        </div>;
      })}
    </div>
    <Button variant="outline" size="sm" className="mt-2" onClick={() => set([
      ...value, {...blank(editor.schema, spec), name: "自定义框桁", enabled: true},
    ])}><Plus /> 添加自定义框桁</Button>
    <p className="mt-2 text-xs text-muted-foreground">取消勾选后保留已录尺寸。关闭某类后若只剩一类，框桁交叠面积暂取 0。</p>
  </fieldset>;
}

/** Render the project's schema fields as normal controls and disclosure panels. */
function Field({editor, field, raw, required}) {
  const spec = specFor(editor.schema, raw);
  const value = locate(editor.project, field);
  if (spec.type === "array") {
    return specFor(editor.schema, spec.items) === editor.schema.$defs.fin
      ? <FinFields {...{editor, field, value}} />
      : <ArrayFields {...{editor, field, value, spec}} />;
  }
  if (spec.type === "object") {
    return <fieldset className="col-span-full min-w-0 rounded-lg border px-3 pb-3">
      <legend className="px-1 text-xs font-semibold">{spec.title}</legend>
      {value ? <>
        <ObjectFields {...{editor, field, spec}} />
        {!required && <Button variant="ghost" size="sm" className="mt-2 text-destructive"
            onClick={() => editor.change(field, undefined)}>移除此项</Button>}
      </> : <Button variant="outline" size="sm" onClick={() => editor.change(field, blank(editor.schema, spec))}>
        <Plus /> 添加{spec.title}
      </Button>}
    </fieldset>;
  }
  return <Scalar {...{value, spec, field, required}} onChange={(next) => editor.change(field, next)} />;
}

/**
 * Select the optical model and keep its fields mutually exclusive.
 * @param {object} props The active window group, its path and its field contract.
 * @returns {React.JSX.Element} The window group's input controls.
 */
function GlazingFields({editor, field, entry, spec}) {
  const layered = Object.hasOwn(entry, "optical_layers");
  const opticalKey = layered ? "optical_layers" : "transmittance";
  return <div className="grid min-w-0 gap-3">
    <ObjectFields editor={editor} field={field} spec={spec}
      keys={["name", "count", "area_m2", "projected_area_m2", "layers"]} />
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={"glazing-optical-" + field.join("-")}>透射率输入</Label>
      <Choice id={"glazing-optical-" + field.join("-")} value={opticalKey}
        options={[["transmittance", "给定整体透射率"], ["optical_layers", "输入分层光学参数"]]}
        onChange={(key) => {
          const next = {...entry};
          delete next[opticalKey];
          next[key] = blank(editor.schema, spec.properties[key]);
          editor.change(field, next);
        }} />
    </div>
    <ObjectFields editor={editor} field={field} spec={spec} keys={[opticalKey]} requiredKeys={[opticalKey]} />
  </div>;
}

/**
 * Edit a zone ID while keeping the active version's references in sync.
 * @param {object} props The version-scoped editor and zone identifier path.
 * @returns {React.JSX.Element} The editable identifier and its inline validation.
 */
function ZoneIdentifier({editor, field}) {
  const versionPath = field.slice(0, 2);
  const version = locate(editor.project, versionPath);
  const previous = locate(editor.project, field);
  const id = "zone-id-" + field.join("-");
  const [draft, setDraft] = useState(previous);
  const [invalid, setInvalid] = useState(false);
  /**
   * Validate the draft ID and update partitions and overrides in one edit.
   * @returns {void}
   */
  function applyId() {
    if (draft === previous) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(draft) || version.aircraft.zones.some((zone) => zone.id === draft)) {
      setInvalid(true);
      return;
    }
    const revised = structuredClone(version);
    revised.aircraft.zones[field.at(-2)].id = draft;
    for (const partition of revised.aircraft.partitions ?? []) {
      for (const side of ["from_zone", "to_zone"]) if (previous && partition[side] === previous) partition[side] = draft;
    }
    for (const scenario of revised.scenarios) {
      const overrides = scenario.zone_overrides;
      if (previous && overrides && Object.hasOwn(overrides, previous)) {
        Object.defineProperty(overrides, draft, {value: overrides[previous], enumerable: true, configurable: true, writable: true});
        delete overrides[previous];
      }
    }
    editor.change(versionPath, revised);
  }
  return <div className="grid min-w-0 gap-1.5">
    <Label htmlFor={id}>舱段 ID *</Label>
    <div className="flex gap-1.5">
      <Input id={id} value={draft} aria-describedby={id + "-help"} aria-invalid={invalid} onChange={(event) => {
        setDraft(event.currentTarget.value);
        setInvalid(false);
      }} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); applyId(); }
      }} />
      <Button type="button" variant="outline" className="shrink-0" onClick={applyId} disabled={draft === previous}>应用</Button>
    </div>
    <p id={id + "-help"} className={"text-xs " + (invalid ? "text-destructive" : "text-muted-foreground")}>
      {invalid ? "使用唯一的 ID，以字母或数字开头，可含下划线或连字符。" : "应用后同步更新隔板和工况覆盖。"}
    </p>
  </div>;
}

/**
 * Display a selectable subset of one schema object's fields.
 * @param {object} props The bound editor, object path, schema and optional field lists.
 * @returns {React.JSX.Element} The laid-out editor controls.
 */
function ObjectFields({editor, field, spec, keys = Object.keys(spec.properties), requiredKeys = []}) {
  return <div className="field-list grid min-w-0 grid-cols-1 gap-3">
    {keys.map((key) => {
      const path = [...field, key];
      if (spec === editor.schema.$defs.zone && key === "id") return <ZoneIdentifier
        key={key + "." + locate(editor.project, path)} editor={editor} field={path} />;
      if (spec === editor.schema.$defs.partition && ["from_zone", "to_zone"].includes(key)) {
        const id = "partition-" + path.join("-");
        const zones = locate(editor.project, [...field.slice(0, 2), "aircraft", "zones"]);
        const counterpart = locate(editor.project, [...field, key === "from_zone" ? "to_zone" : "from_zone"]);
        return <div className="grid min-w-0 gap-1.5" key={key}>
          <Label htmlFor={id}>{spec.properties[key].title} *</Label>
          <Choice id={id} value={locate(editor.project, path)} placeholder="选择舱段"
            options={zones.filter((zone) => zone.id && zone.id !== counterpart).map((zone) => [zone.id, zone.name + " · " + zone.id])}
            onChange={(selected) => editor.change(path, selected)} />
        </div>;
      }
      return <Field key={key} editor={editor} field={path}
        raw={spec.properties[key]} required={spec.required?.includes(key) || requiredKeys.includes(key)} />;
    })}
  </div>;
}

/**
 * Display an editor card with its unit or change-scope explanation.
 * @param {{title: string, description?: string, children: React.ReactNode}} props Editor content and labels.
 * @returns {React.JSX.Element} The parameter card.
 */
function InputCard({title, description, children}) {
  return <Card className="min-w-0 gap-4 @container">
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
    <CardContent className="grid gap-4">{children}</CardContent>
  </Card>;
}

/** Edit zone- and case-specific overrides, leaving empty fields inherited. */
function Overrides({editor, path, keys}) {
  return <ObjectFields editor={editor} field={path} spec={editor.schema.$defs.override} keys={keys} />;
}

/**
 * Guide entry through the same boundary branches used by the calculation engine.
 * @param {object} props The selected scenario, version, editor and removal action.
 * @returns {React.JSX.Element} The active scenario's grouped inputs.
 */
function EnvironmentInputs({editor, casePath, version, scenario, overriding, zone, onRemoveCase, onImportSolar}) {
  const spec = editor.schema.$defs.scenario;
  const prescribed = Object.hasOwn(scenario, "skin_c");
  const flight = scenario.mode === "flight";
  const speedKey = Object.hasOwn(scenario, "true_airspeed_m_s") ? "true_airspeed_m_s" : "mach";
  const mach = speedKey === "mach" ? scenario.mach
    : scenario.true_airspeed_m_s / Math.sqrt(1.4 * 287 * (scenario.ambient_c + 273.15));
  const exteriorBalance = !prescribed && (!flight || scenario.altitude_m >= 16000 || mach >= 2);
  const source = Object.hasOwn(scenario, "solar_profile_id") ? "profile"
    : Object.hasOwn(scenario, "solar_w_m2") ? "direct" : "none";
  const profiles = version.solar_profiles;
  const profile = profiles.find((item) => item.id === scenario.solar_profile_id);
  return <InputCard title="当前工况输入" description={scenario.label}>
    <fieldset className="input-section">
      <legend>包线与目标温度</legend>
      <ObjectFields editor={editor} field={casePath} spec={spec}
        keys={["id", "label", "mode", "altitude_m", "ambient_c", "cabin_c", "below_c"]} />
      <div className="rounded-md bg-muted/60 px-3 py-2">
        <p className="mb-2 text-xs font-medium">{zone.name} · 本工况舱温覆盖</p>
        <Overrides editor={editor} path={overriding} keys={["cabin_c"]} />
        <p className="mt-1.5 text-xs text-muted-foreground">留空沿用工况默认舱温。</p>
      </div>
    </fieldset>
    <fieldset className="input-section">
      <legend>蒙皮边界</legend>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="skin-source">蒙皮温度来源</Label>
        <Choice id="skin-source" value={prescribed ? "prescribed" : "calculated"}
          options={[["calculated", "按外界条件求解"], ["prescribed", "实测或指定温度"]]}
          onChange={(choice) => editor.change([...casePath, "skin_c"], choice === "prescribed" ? "" : undefined)} />
      </div>
      {prescribed && <ObjectFields editor={editor} field={casePath} spec={spec}
        keys={["skin_c"]} requiredKeys={["skin_c"]} />}
      {!prescribed && flight && <div className="grid min-w-0 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="flight-speed-source">飞行速度输入方式</Label>
          <Choice id="flight-speed-source" value={speedKey} options={[["mach", "马赫数"], ["true_airspeed_m_s", "真空速"]]}
            onChange={(key) => {
              const {mach: oldMach, true_airspeed_m_s: oldSpeed, ...next} = scenario;
              editor.change(casePath, {...next, [key]: ""});
            }} />
        </div>
        <ObjectFields editor={editor} field={casePath} spec={spec} keys={[speedKey]} requiredKeys={[speedKey]} />
        <p className="text-xs leading-relaxed text-muted-foreground">马赫数低于 2 且海拔低于 16,000 m 时，使用教材恢复温度近似。</p>
      </div>}
      {exteriorBalance && <>
        <ObjectFields editor={editor} field={casePath} spec={spec}
          keys={["h_outside_w_m2_k"]} requiredKeys={["h_outside_w_m2_k"]} />
        <Disclosure title="蒙皮辐射与吸收" action="查看边界" closeAction="收起边界">
          <ObjectFields editor={editor} field={casePath} spec={spec}
            keys={["sky_k", "ground_k", "skin_emissivity", "ground_emissivity", "solar_absorptivity", "skin_projection_ratio"]} />
        </Disclosure>
      </>}
    </fieldset>
    <fieldset className="input-section">
      <legend>太阳辐照</legend>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="irradiance-source">辐照输入方式</Label>
        <Choice id="irradiance-source" value={source} options={[
          ["none", "无太阳辐照"], ["direct", "直接给定辐照度"],
          ...(profiles.length || source === "profile" ? [["profile", "引用本版本辐照廓线"]] : []),
        ]} onChange={(choice) => {
          const {solar_w_m2: oldValue, solar_profile_id: oldProfile, ...next} = scenario;
          if (choice === "profile") next.solar_profile_id = profiles.length === 1 ? profiles[0].id : "";
          if (choice === "direct") next.solar_w_m2 = "";
          editor.change(casePath, next);
        }} />
      </div>
      {!profiles.length && <Button variant="outline" size="sm" className="justify-self-start"
        onClick={onImportSolar}>导入辐照 CSV</Button>}
      {source === "direct" && <ObjectFields editor={editor} field={casePath} spec={spec}
        keys={["solar_w_m2"]} requiredKeys={["solar_w_m2"]} />}
      {source === "profile" && <>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="irradiance-profile">辐照廓线 *</Label>
          <Choice id="irradiance-profile" value={scenario.solar_profile_id} placeholder="选择廓线"
            options={profiles.map((item) => [item.id, item.id + " · " + OPTIONS[item.altitude_basis]])}
            disabled={!profiles.length}
            onChange={(choice) => editor.change([...casePath, "solar_profile_id"], choice)} />
          {!profiles.length && <p className="text-xs text-muted-foreground">先在工程与来源中导入辐照廓线。</p>}
          {profile && <p className="break-words text-xs text-muted-foreground">{profile.source}</p>}
        </div>
        {profile?.altitude_basis === "agl" && <ObjectFields editor={editor} field={casePath} spec={spec}
          keys={["ground_elevation_m"]} requiredKeys={["ground_elevation_m"]} />}
      </>}
    </fieldset>
    <Disclosure title="求解容差与迭代上限" action="查看设置" closeAction="收起设置">
      <ObjectFields editor={editor} field={casePath} spec={spec} keys={["solver"]} />
    </Disclosure>
    {version.scenarios.length > 1 && <Button variant="ghost" className="justify-self-start text-destructive"
      size="sm" onClick={onRemoveCase}><Trash2 /> 移除此工况</Button>}
  </InputCard>;
}

/**
 * Render the relevant fields alongside the selected case's calculated values.
 * @param {object} props The editor, selected method, active indices and import/remove actions.
 * @returns {React.JSX.Element} The parameters for the selected calculation block.
 */
export function MethodInputs({editor, view, versionIndex, caseIndex, zoneIndex, onImportSolar, onRemoveCase}) {
  const defs = editor.schema.$defs;
  const versionPath = ["scenario_sets", versionIndex];
  const aircraftPath = [...versionPath, "aircraft"];
  const current = locate(editor.project, [...aircraftPath, "zones", zoneIndex]);
  const zonePath = [...aircraftPath, "zones", zoneIndex];
  const casePath = [...versionPath, "scenarios", caseIndex];
  const scenario = locate(editor.project, casePath);
  const overriding = [...casePath, "zone_overrides", current.id];
  if (view === "environment") {
    return <EnvironmentInputs {...{editor, casePath, scenario, overriding, onRemoveCase, onImportSolar}} zone={current}
      version={locate(editor.project, versionPath)} />;
  }
  if (view === "wall") {
    return <InputCard title="外壁与框桁输入" description={current.name + " · 同一版本内共享"}>
      <fieldset className="input-section">
        <legend>舱段几何</legend>
        <ObjectFields editor={editor} field={zonePath} spec={defs.zone}
          keys={["length_m", "volume_m3", "h_inside_w_m2_k"]} />
      </fieldset>
      <figure className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <div className="fin-graphic" role="img" aria-label="矩形肋片截面，厚度为短边，肋片高度从蒙皮到端部，沿向长度平行于蒙皮">
          <span className="fin-height">肋片高度 L</span>
          <span className="fin-span">沿向长度 b</span>
          <span className="fin-thickness">厚度 δ</span>
          <span className="fin-base">占位宽度</span>
        </div>
        <figcaption className="text-center">框桁肋片与基部蒙皮</figcaption>
      </figure>
      <ObjectFields editor={editor} field={[...zonePath, "wall"]} spec={defs.wall}
          keys={["area_m2", "fins", "fin_overlap_m2", "layers"]} />
    </InputCard>;
  }
  if (view === "glazing") {
    return <InputCard title="透明面输入" description={current.name + " · 材料与几何按版本存储"}>
      <ObjectFields editor={editor} field={zonePath} spec={defs.zone} keys={["glazing"]} />
      <h3 className="font-medium">当前工况的窗投影</h3>
      <p className="text-xs text-muted-foreground">留空沿用默认值。背照时填 0。</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(current.glazing || []).map((window) => {
          const field = [...overriding, "window_projection_m2", window.name];
          return <Scalar key={window.name} field={field} value={locate(editor.project, field)}
            spec={{type: "number", title: window.name + " · 每片投影（m²）", minimum: 0,
              maximum: window.area_m2, default: window.projected_area_m2}}
            onChange={(value) => editor.change(field, value)} />;
        })}
      </div>
    </InputCard>;
  }
  if (view === "floor") {
    return <InputCard title="地板与隔舱输入" description={current.name + " · 可覆盖当前工况的下方温度"}>
      <ObjectFields editor={editor} field={zonePath} spec={defs.zone} keys={["floor"]} />
      <Overrides editor={editor} path={overriding} keys={["below_c"]} />
      <ObjectFields editor={editor} field={aircraftPath} spec={defs.aircraft} keys={["partitions"]} />
    </InputCard>;
  }
  if (view === "radiation") {
    return <InputCard title="辐射源与接收面" description={current.name + " · 长波辐射参数按版本存储"}>
      <ObjectFields editor={editor} field={zonePath} spec={defs.zone} keys={["inner_radiation"]} />
    </InputCard>;
  }
  if (view === "internal") {
    const baseline = ["crew", "crew_w_each", "attendants", "attendant_w_each", "passengers", "passenger_w_each", "equipment_w"];
    const override = ["crew", "attendants", "passengers", "equipment_w", "leak_kg_s", "leak_c", "anti_ice_w"];
    return <div className="grid gap-4">
      <InputCard title="当前工况覆盖" description={scenario.label + " · " + current.name + "，空白沿用基准"}>
        <Overrides editor={editor} path={overriding} keys={override} />
      </InputCard>
      <InputCard title="舱段基准值" description="同一工况版本内共享">
        <ObjectFields editor={editor} field={zonePath} spec={defs.zone} keys={baseline} />
      </InputCard>
    </div>;
  }
  return <InputCard title="飞机与工况版本" description="舱段几何、材料、来源和辐照廓线">
    <Button variant="outline" className="justify-self-start" onClick={onImportSolar}>导入辐照 CSV</Button>
    <ObjectFields editor={editor} field={aircraftPath} spec={defs.aircraft} />
    <ObjectFields editor={editor} field={versionPath} spec={defs.scenarioSet} keys={["source", "solar_profiles"]} />
  </InputCard>;
}
