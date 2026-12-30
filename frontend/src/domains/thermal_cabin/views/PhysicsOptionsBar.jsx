import React from "react";
import {Activity, ChevronDown, Info, SlidersHorizontal} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {Switch} from "@/components/ui/switch";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {WorkflowSelect} from "../../../workflow/Select";
import {SlidingTabContainer} from "../../../workflow/TabsBar";
import {formatValue} from "../../../workflow/values";
import "./physics-options.css";

const PROFILES = {handoff_compat: "标准模式", ch3_steady_full: "完整稳态模型", ch3_transient: "瞬态仿真"};
const PROFILE_DOCS = {
  handoff_compat: {
    title: "标准模式",
    formula: "默认",
    summary: "采用标准查表蒙皮温度、经典空气夹层与基础分项配置，保证既有基准与 78 座客机参考结果精确复现。",
    effect: "关闭内表面辐射、防冰射流、空气泄漏、强迫通风夹层与瞬态求解；保持既有工程稳定复现。",
  },
  ch3_steady_full: {
    title: "完整稳态模型",
    formula: "§3.1 式 3-1 至 3-77",
    summary: "完整启用《飞行器环境控制》稳态传热与辐射方程，包含外表面耦合热平衡、Eckert 参考温度、密度修正对流、气隙腔高倾角、隔板边缘肋片及内辐射、防冰、漏气。",
    effect: "不修改飞机本体几何，仅切换求解方程模型；若机型未配置防冰或漏气参数，对应附加项计为 0 W。",
  },
  ch3_transient: {
    title: "瞬态仿真",
    formula: "§3.2 式 3-81 至 3-131",
    summary: "在完整稳态模型基础上开启时间历程瞬态求解，默认启用一维隐式有限差分法沿工况剖面步进，输出外温、内壁温、舱温与热载荷瞬态响应曲线。",
    effect: "右侧「热流构成」面板自动展示双轴瞬态响应曲线，适合分析爬升、巡航、地面暴晒热惯性与温升峰值。",
  },
};

const SWITCHES = {
  wall: ["外壁与隔框", "围护结构", true, "计算机身净蒙皮、隔热层、空气夹层以及隔框与长桁肋片的稳态传热。", "关闭后外壁与隔框热流置为 0 W，并记入未计入项，用于单分项敏感性拆解。", "围护结构"],
  floor: ["气密地板", "分层导热", true, "计算客舱气密地板的梁间通道与地板梁肋片传热（式 3-47 至 3-58 或指定 U 值）。", "关闭后跳过所有舱段地板分支，便于评估货舱或翼盒传热占比。", "式 3-47 至 3-58"],
  partitions: ["隔舱壁", "端隔板与隔框", true, "计算外端压力隔框与舱间隔板的导热及周边蒙皮边缘肋片热桥。", "关闭后跳过全部端隔板与舱间隔板，舱间互传热流置为 0 W。", "式 3-43"],
  glazing_conduction: ["舷窗导热", "温差传热", true, "计算风挡、观察窗与舷窗因内外温差引起的导热传热项。", "关闭后舷窗导热置为 0 W，不影响太阳辐射透射项的独立开关。", "温差传热"],
  solar_radiation: ["太阳辐射", "日照透射", true, "计算太阳直射经舷窗与风挡透射（及可选玻璃吸收二次放热）进入座舱的辐射热载荷。", "关闭后太阳辐射热流置为 0 W，适合模拟夜间或无日照遮蔽工况。", "式 3-41"],
  internal_radiation: ["内表面辐射", "长波辐射", false, "计算座舱热蒙皮或舷窗内表面与舱内冷壁之间的长波辐射换热。", "需在「防冰、泄漏与内表面辐射」中配置内辐射偶对；未配置时计为 0 W。", "式 3-59"],
  personnel: ["人员热载荷", "机组与乘客", true, "计算机组与乘客显热散热（支持活动等级、冷天系数及潜热散湿参考读数）。", "关闭后人员散热置为 0 W，适合空机地面冷浸或纯结构漏热评估。", "表 3-1"],
  equipment: ["电子设备", "机载散热", true, "按额定功率、机械效率与占空比计算座舱内电子电气设备净发热量。", "关闭后设备散热置为 0 W；当前方案由画布上的设备节点开关控制。", "式 3-61"],
  anti_icing: ["防冰装置", "防冰附加热", false, "计算热空气防冰平曲面射流（式 3-62 至 3-65）或电热风挡膜（§5.2）向座舱传入的附加热载荷。", "需在机型本体配置防冰参数并在工况开启防冰；未配置时计为 0 W。", "式 3-62"],
  leakage: ["空气泄漏", "气密漏气", false, "计算增压座舱冷气外泄损失或外气渗入引起的热载荷，并按 §2.4 校核允许漏气率。", "冷气外泄按质量流量 × 比热 × 舱内外温差计入制冷负荷；未配置泄漏路径时计为 0 W。", "式 3-66"],
  ventilated_gap: ["通风夹层", "强迫通风", false, "启用强迫通风空气夹层模型（舱内排气或逆向送风，式 3-26 至 3-39），自动联动空气夹层计算模型。", "无流量时按静止夹层计算。", "式 3-36"],
  transient: ["瞬态求解", "时间历程", false, "开启 §3.2 瞬态热载荷求解，根据选定瞬态算法与时间步长计算壁温与舱温时间历程。", "开启后下方显示时长、步长与网格数配置，并在右侧「热流构成」绘制瞬态曲线。", "§3.2 时间历程"],
};

const METHODS = {
  skin_boundary: ["蒙皮边界", {
    handoff_table: "标准查表", adiabatic_recovery: "绝热恢复温度",
    adiabatic_radiation_3_68: "绝热辐射平衡", coupled_balance_3_67: "耦合热平衡",
  }, {
    formula: "式 3-67 至 3-69",
    summary: "决定蒙皮外表面温度的推导方程，覆盖工程经验表、气动恢复温度与辐射对流联立平衡。",
    choices: {
      handoff_table: "沿用标准恢复系数表与地面经验式，保证既有工程数值完全一致。",
      adiabatic_recovery: "按绝热恢复温度 Tₑ = Tₕ(1 + 0.2 r Ma²) 计算高速气动加热边界。",
      adiabatic_radiation_3_68: "忽略壁面导热项，联立外流对流、太阳吸收与天空地面长波辐射求解蒙皮温度（式 3-68）。",
      coupled_balance_3_67: "最完整模型：将外流对流、太阳吸收、天空地面长波辐射与壁面导热联立迭代求解（式 3-67）。",
    },
  }],
  exterior_h: ["外流换热", {
    none: "不计算", laminar_plate_3_76: "层流平板", turbulent_plate_3_76p: "湍流平板",
  }, {
    formula: "式 3-76、3-76′、3-77",
    summary: "计算蒙皮外表面对流换热系数，结合 Eckert 参考温度 T* 评估高速可压缩物性；地面静风自动改用自然对流。",
    choices: {
      none: "直接采用显式或查表蒙皮温度，不额外求解外流边界层。",
      laminar_plate_3_76: "层流局部平板关联式 Nu = 0.332 Re^0.5 Pr^0.33（式 3-76），适合低雷诺数前缘段。",
      turbulent_plate_3_76p: "湍流局部平板关联式 Nu = 0.0296 Re^0.8 Pr^0.4（式 3-76′），适合大多数机身段巡航工况。",
    },
  }],
  interior_h: ["舱内换热", {
    direct: "直接指定", velocity_linear_3_75: "按流速估算", density_corrected_3_71: "按空气密度修正",
    cabin_flow_3_73: "按舱内流量估算", passenger_plate_3_72: "按客机壁面估算",
  }, {
    formula: "式 3-70 至 3-75",
    summary: "决定舱内壁面对流换热系数的关联式，可体现舱压密度变化或环控送风量影响。",
    choices: {
      direct: "使用机型壁面物性中直接指定的常数对流系数。",
      velocity_linear_3_75: "按组合线性式 10.85 + 4.97 v 计算（式 3-75）。",
      density_corrected_3_71: "计入座舱空气密度修正 (8.23 + 4.28 v) × √(ρ / ρ₀)（式 3-71），适合高空低压座舱。",
      cabin_flow_3_73: "按环控质量流量（kg/h）计算 11.33 + 0.0104 qₘ（式 3-73）。",
      passenger_plate_3_72: "按客机平板式 11.34 + 5.84 v 计算（式 3-72）。",
    },
  }],
  air_gap: ["空气夹层", {
    handoff_legacy: "标准夹层模型", textbook_cavity_3_15_20: "静止气隙模型",
    ventilated_gap_3_36_39: "强迫通风模型",
  }, {
    formula: "式 3-15 至 3-20、3-36 至 3-39",
    summary: "决定壁面空气夹层的自然对流、辐射与强迫通风传热计算方法。",
    choices: {
      handoff_legacy: "沿用标准经典空气夹层迭代算法，保证基准完全一致。",
      textbook_cavity_3_15_20: "完整计入腔高比 (δ/h)^(1/9)、竖直水平与倾斜修正以及过渡区诊断（式 3-15 至 3-20）。",
      ventilated_gap_3_36_39: "按强迫通风夹层排气或逆向暖风公式计算（式 3-36 至 3-39），并自动开启「通风夹层」开关。",
    },
  }],
  partition: ["隔舱壁模型", {simple_1d: "一维导热", textbook_edge_fin_3_43: "含边缘热桥"}, {
    formula: "式 3-43 至 3-46",
    summary: "决定端隔板与舱间隔板的传热算法，决定是否计入周边蒙皮接触的热桥肋片。",
    choices: {
      simple_1d: "采用一维串联热阻计算隔板传热，与默认模型一致。",
      textbook_edge_fin_3_43: "计入双侧对流膜阻、独立金属与隔热层导热系数及周边蒙皮边缘肋片热桥（式 3-43）。",
    },
  }],
  glazing_optics: ["舷窗光学", {single_transmittance: "单层透射", multilayer_reflection_3_41: "多层玻璃反射"}, {
    formula: "式 3-40 至 3-42",
    summary: "决定太阳辐射透过单层或多层风挡舷窗的透射率及玻璃吸收二次放热计算方式。",
    choices: {
      single_transmittance: "直接使用窗组给定的等效总透射率 τ，按 τ × qₛ × Aₚ 计算。",
      multilayer_reflection_3_41: "按多层多次反射 τ = ∏τᵢ / (1 − ∏ρᵢ) 计算（式 3-41），并按吸收比例计入二次向舱放热。",
    },
  }],
  transient_solver: ["瞬态算法", {
    lumped_bi_lt_01: "集总热容", insulated_series_bi_gt_01: "绝热壁级数", implicit_fdm_profile: "隐式有限差分",
  }, {
    formula: "§3.2 式 3-81 至 3-131",
    summary: "当「瞬态求解」开关打开时，选择壁面非稳态导热与座舱温升的数值或解析方法。",
    choices: {
      lumped_bi_lt_01: "§3.2.1 集总热容解析法（Bi ≤ 0.1），含蒙皮响应与框桁滞后系数 φ。",
      insulated_series_bi_gt_01: "§3.2.2 绝热壁一维特征值级数法（Bi > 0.1），含恒冷温升 F₂、F₃ 与设备热容。",
      implicit_fdm_profile: "§3.2.2-3 无条件稳定后向欧拉三对角隐式差分，适合任意飞行剖面与多层壁面。",
    },
  }],
};

const CONFIG = {duration_s: 3600, dt_s: 60, spatial_nodes: 12, initial_temp_mode: "steady_start"};
const GRID_FIELDS = {
  duration_s: ["时长（秒）", "瞬态仿真总历时，默认 3600 s（1 小时）；若工况含飞行剖面时间序列则自动覆盖。"],
  dt_s: ["步长（秒）", "时间离散步长 Δt，建议 10 至 120 s；步长越小响应峰值越精细。"],
  spatial_nodes: ["网格数", "隐式有限差分沿壁厚方向的空间节点数（至少 2 节点，推荐 10 至 20）。"],
};
const GAP = "ventilated_gap_3_36_39";
const CAVITY = "textbook_cavity_3_15_20";
const EXTERIOR = "turbulent_plate_3_76p";
const WALL = ["wall"], FLOOR = ["floor", "partitions"];
const GLAZING = ["glazing_conduction", "solar_radiation", "internal_radiation"];
const INTERNAL = ["personnel", "equipment", "anti_icing", "leakage"];
const BRANCHES = {
  mod_wall: WALL, wall: WALL, mod_floor_endwall: FLOOR, floor_bulkhead: FLOOR,
  mod_glazing_solar: GLAZING, glazing_solar: GLAZING, mod_internal: INTERNAL, internal: INTERNAL,
  "structure.band_map": WALL, "structure.fin_region": WALL, "structure.skin_band": WALL, "boundary.materials": WALL,
  "branch.floor_gate": ["floor"], "floor.boundary": ["floor"], "floor.fin_geometry": ["floor"],
  "floor.solve": ["floor"], "partition.endwall": ["partitions"], "glazing.solve": GLAZING,
  "glazing.inventory": GLAZING, "loads.equipment": ["equipment"], "loads.personnel": ["personnel"],
};

/** Mark a branch off only if all its physical channels are disabled.
 * @param {string} key @param {object} workflow @returns {boolean} */
export function isBranchOff(key, workflow) {
  const switches = workflow.options?.switches;
  if (!switches || !Object.hasOwn(BRANCHES, key)) return false;
  return BRANCHES[key].every(name => {
    if (name === "equipment" && switches.equipment == null) {
      return workflow.nodes?.some(node => node.id === "n22" && node.enabled === false);
    }
    return (switches[name] ?? SWITCHES[name][2]) === false;
  });
}

/** Resolve one schema descriptor from keyed or ordered metadata.
 * @param {object|Array} entries @param {string} key @returns {object|undefined} */
function descriptor(entries, key) {
  return Array.isArray(entries) ? entries.find(item => (item.key ?? item.id ?? item.value) === key) : entries?.[key];
}

/** Keep technical enum names out of the visible menu.
 * @param {object} field @param {object} labels @returns {object[]} */
function choices(field, labels) {
  const items = Array.isArray(field) ? field : field?.options ?? field?.choices ?? field?.enum ?? field?.values;
  return (Array.isArray(items) ? items : Object.keys(labels)).map(item => {
    const value = typeof item === "string" ? item : item.value ?? item.id;
    return {value, label: labels[value] ?? item.label ?? item.title};
  }).filter(item => item.label);
}

/** Expand profile-only documents without writing defaults back on open.
 * @param {object} schema @param {object} raw @returns {object} */
function resolveOptions(schema, raw = {}) {
  const profile = raw.profile ?? (raw.switches || raw.methods || raw.transient_config ? "custom" : "handoff_compat");
  const full = profile === "ch3_steady_full" || profile === "ch3_transient";
  const base = full ? profile : "handoff_compat";
  const entry = descriptor(schema.profiles, base);
  const defaults = entry?.options ?? entry?.defaults ?? schema.profile_defaults?.[base] ?? entry;
  const switches = Object.fromEntries(Object.entries(SWITCHES).map(([key, row]) =>
    [key, full ? key !== "transient" || profile === "ch3_transient" : descriptor(schema.switches, key)?.default ?? row[2]]));
  const methods = Object.fromEntries(Object.entries(METHODS).map(([key, row]) =>
    [key, descriptor(schema.methods, key)?.default ?? Object.keys(row[1])[0]]));
  if (full) Object.assign(methods, {
    skin_boundary: "coupled_balance_3_67", exterior_h: EXTERIOR, interior_h: "density_corrected_3_71",
    air_gap: profile === "ch3_transient" ? GAP : CAVITY, partition: "textbook_edge_fin_3_43", glazing_optics: "multilayer_reflection_3_41",
    transient_solver: profile === "ch3_transient" ? "implicit_fdm_profile" : "lumped_bi_lt_01",
  });
  return {profile, switches: {...switches, ...defaults?.switches, ...raw.switches},
    methods: {...methods, ...defaults?.methods, ...raw.methods},
    transient_config: {...CONFIG, ...defaults?.transient_config, ...raw.transient_config}};
}

/** Return the matching built-in profile ID when effective switches, methods, and transient config match exactly.
 * @param {object} schema @param {object} options @param {boolean} hasEquipmentNode @returns {string|null} */
function detectProfile(schema, options, hasEquipmentNode) {
  for (const id of Object.keys(PROFILES)) {
    const preset = resolveOptions(schema, {profile: id});
    const switchesMatch = Object.keys(SWITCHES).every(key =>
      (hasEquipmentNode && key === "equipment") || Boolean(options.switches?.[key]) === Boolean(preset.switches[key]));
    if (!switchesMatch) continue;
    const methodsMatch = Object.keys(METHODS).every(key => options.methods?.[key] === preset.methods[key]);
    if (!methodsMatch) continue;
    const configKeys = Object.keys({...CONFIG, ...preset.transient_config, ...options.transient_config});
    const configMatch = configKeys.every(key => {
      const a = options.transient_config?.[key];
      const b = preset.transient_config?.[key];
      return typeof b === "number" ? Number(a) === b : a === b;
    });
    if (configMatch) return id;
  }
  return null;
}

/** Apply coupled settings in the same undo transaction and snap back to a preset when values match.
 * @param {object} options @param {string} group @param {string} key @param {string|boolean|number} value
 * @param {object} schema @param {boolean} hasEquipmentNode @returns {object} */
function changeOption(options, group, key, value, schema = {}, hasEquipmentNode = false) {
  const next = {...options, profile: "custom", switches: {...options.switches}, methods: {...options.methods},
    transient_config: {...options.transient_config}};
  next[group][key] = value;
  if (key === "ventilated_gap") next.methods.air_gap = value ? GAP : CAVITY;
  if (key === "air_gap" && value === GAP) next.switches.ventilated_gap = true;
  if (["coupled_balance_3_67", "adiabatic_radiation_3_68"].includes(next.methods.skin_boundary)
    && next.methods.exterior_h === "none") {
    if (key === "exterior_h") next.methods.skin_boundary = "adiabatic_recovery";
    else if (key === "skin_boundary") next.methods.exterior_h = EXTERIOR;
  }
  const matched = detectProfile(schema, next, hasEquipmentNode);
  if (matched) next.profile = matched;
  return next;
}

/** Commit a complete number on blur or Enter, keeping intermediate keystrokes out of history.
 * @param {object} props @returns {React.JSX.Element} */
function TimeField({name, value, busy, minimum, onCommit, onInspect}) {
  const [text, setText] = React.useState(String(value));
  const number = Number(text);
  const [label, desc] = GRID_FIELDS[name];
  const valid = Number.isFinite(number) && number > 0 && number >= minimum &&
    (name !== "spatial_nodes" || (Number.isInteger(number) && number >= 2));
  const doc = {title: label, formula: "§3.2 瞬态参数", summary: desc};
  return <Label className="tc-time-field" onMouseEnter={() => onInspect(doc)} onFocus={() => onInspect(doc)}>
    {label}
    <Input type="number" value={text} disabled={busy} data-transient-config={name}
      aria-label={label} aria-invalid={!valid} step={name === "spatial_nodes" ? 1 : "any"}
      min={minimum}
      onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { event.preventDefault(); setText(String(value)); }
      }}
      onBlur={() => {
        if (valid && number !== value) onCommit(number);
        else setText(String(value));
      }}/>
  </Label>;
}

/** Render the registered HUD slot as an isolated component fiber so hooks never leak into callers.
 * @param {object} props @returns {React.JSX.Element} */
function PhysicsOptionsBarContent({project, preset, busy, onChangeOptions, iconOnly = false}) {
  const [popoverOpen, setPopoverOpen] = React.useState(false);
  const [tipOpen, setTipOpen] = React.useState(false);
  const [activeDoc, setActiveDoc] = React.useState(null);
  const schema = preset?.physics_options_schema ?? {};
  const equipmentNode = project.workflow.nodes?.find(node => node.id === "n22" && node.type === "loads.equipment");
  const hasEquipmentNode = Boolean(equipmentNode);
  const rawOptions = resolveOptions(schema, project.workflow.options);
  const snappedProfile = rawOptions.profile === "custom" ? detectProfile(schema, rawOptions, hasEquipmentNode) : null;
  const options = snappedProfile ? {...rawOptions, profile: snappedProfile} : rawOptions;
  const {profile, switches, methods, transient_config: config} = options;
  const badge = PROFILES[profile] ?? "自定义";

  /** Preserve the handoff equipment node as the only authority for its channel.
   * @param {object} next @returns {void} */
  function commit(next) {
    if (equipmentNode) {
      const {equipment, ...rest} = next.switches;
      onChangeOptions({...next, switches: rest});
    } else onChangeOptions(next);
  }

  return <Popover open={popoverOpen} onOpenChange={open => {
    setPopoverOpen(open);
    if (open) setTipOpen(false);
    else setActiveDoc(null);
  }}>
    <Tooltip open={!popoverOpen && tipOpen} onOpenChange={next => setTipOpen(!popoverOpen && next)} disableHoverableContent>
      <TooltipTrigger asChild onPointerDownCapture={() => setTipOpen(false)} onClickCapture={() => setTipOpen(false)}>
        <PopoverTrigger asChild>
          {iconOnly ? (
            <Button variant="ghost" size="icon-xs" type="button" className="tc-physics-trigger wb-vrail-btn" disabled={busy}
              data-testid="physics-options-trigger" data-profile={profile} aria-label={`计算选项 ${badge}`}>
              <SlidersHorizontal size={15}/>
            </Button>
          ) : (
            <Button variant="ghost" size="sm" type="button" className="tc-physics-trigger" disabled={busy}
              data-testid="physics-options-trigger" data-profile={profile} aria-label={`计算选项 ${badge}`}>
              <SlidersHorizontal size={15}/><span>计算选项</span><strong>{badge}</strong><ChevronDown size={13}/>
            </Button>
          )}
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side={iconOnly ? "left" : "bottom"} sideOffset={8}>
        {iconOnly ? `计算选项（${badge}）` : "控制热负荷分项开关与计算模型"}
      </TooltipContent>
    </Tooltip>
    <PopoverContent className="tc-physics-panel" data-testid="physics-options-popover" aria-label="计算选项"
      align="start" side={iconOnly ? "left" : "bottom"} collisionPadding={12} sideOffset={9}
      onOpenAutoFocus={event => event.preventDefault()}
      onMouseLeave={() => setActiveDoc(null)}>
      <header>
        <div>
          <strong>计算选项</strong>
          <span aria-live="polite">{badge}</span>
        </div>
        <SlidingTabContainer activeKey={profile} variant="pill" className="tc-physics-presets" role="group" aria-label="计算模式预设">
          {Object.entries(PROFILES).map(([id, label]) => {
            const doc = PROFILE_DOCS[id];
            const info = {title: doc.title, formula: doc.formula, summary: doc.summary, detail: doc.effect, detailLabel: "切换效果"};
            return <Button key={id} variant="ghost" size="sm" type="button"
              data-physics-profile={id} aria-pressed={profile === id} disabled={busy}
              onMouseEnter={() => setActiveDoc(info)} onFocus={() => setActiveDoc(info)}
              onClick={() => { if (rawOptions.profile !== id) commit(resolveOptions(schema, {profile: id})); }}>{label}</Button>;
          })}
        </SlidingTabContainer>
      </header>
      <section>
        <h3>物理分项开关</h3>
        <div className="tc-physics-grid">
          {Object.entries(SWITCHES).map(([key, [label, hint, , summary, effect, formula]]) => {
            const field = descriptor(schema.switches, key);
            const owned = key === "equipment" && equipmentNode;
            const title = label ?? field?.label;
            const checked = owned ? equipmentNode.enabled !== false : switches[key];
            const info = {
              title,
              formula: field?.formula || formula || hint,
              summary: field?.description || summary,
              detail: owned ? "当前方案由画布上的电子设备节点独立控制开关状态，避免与计算选项冲突。" : effect,
              detailLabel: checked ? "当前已开启" : "当前已关闭",
            };
            return <Label key={key} className="tc-physics-switch"
              onMouseEnter={() => setActiveDoc(info)} onFocus={() => setActiveDoc(info)}>
              <span>{title}</span><small>{owned ? "随设备节点" : hint}</small>
              <Switch size="sm" aria-label={title} data-physics-switch={key} disabled={busy || !!owned}
                checked={checked}
                onCheckedChange={value => commit(changeOption(options, "switches", key, value, schema, hasEquipmentNode))}/>
            </Label>;
          })}
        </div>
      </section>
      <section>
        <h3>计算模型</h3>
        <div className="tc-physics-grid tc-methods">
          {Object.entries(METHODS).map(([key, [label, labels, doc]]) => {
            const field = descriptor(schema.methods, key);
            const title = label || (/[\u4e00-\u9fff]/.test(field?.label) ? field.label : key);
            const currentVal = methods[key];
            const currentLabel = labels[currentVal] || currentVal;
            const currentDetail = doc.choices[currentVal] || "";
            const info = {
              title,
              formula: doc.formula,
              summary: field?.description || doc.summary,
              detail: `${currentLabel}：${currentDetail}`,
              detailLabel: "当前模型",
            };
            return <div className="tc-physics-method" key={key}
              onMouseEnter={() => setActiveDoc(info)} onFocus={() => setActiveDoc(info)}>
              <span className="tc-method-label">{title}</span>
              <WorkflowSelect compact value={currentVal} aria-label={title} data-physics-method={key}
                options={choices(field, labels)} disabled={busy}
                onChange={value => commit(changeOption(options, "methods", key, value, schema, hasEquipmentNode))}/>
            </div>;
          })}
        </div>
      </section>
      {switches.transient && <section>
        <h3>瞬态配置</h3>
        <div className="tc-time-grid">
          {Object.keys(GRID_FIELDS).map(name => <TimeField key={name + ":" + config[name]} name={name}
            minimum={descriptor(schema.transient_config, name)?.minimum ?? (name === "spatial_nodes" ? 2 : 0)}
            value={config[name]} busy={busy} onInspect={setActiveDoc} onCommit={value => commit(changeOption(options, "transient_config", name, value, schema, hasEquipmentNode))}/>)}
        </div>
      </section>}
      <footer className="tc-option-doc" data-testid="physics-option-hover" data-active={activeDoc ? "true" : "false"} aria-live="polite">
        {activeDoc ? <>
          <div className="tc-option-doc-head">
            <strong>{activeDoc.title}</strong>
            {activeDoc.formula && <span>{activeDoc.formula}</span>}
          </div>
          <p>{activeDoc.summary}</p>
          {activeDoc.detail && <div className="tc-option-doc-detail">
            <b>{activeDoc.detailLabel}</b><span>{activeDoc.detail}</span>
          </div>}
        </> : <div className="tc-option-doc-idle">
          <Info size={14}/>
          <span>把鼠标放在任意选项上查看说明</span>
        </div>}
      </footer>
    </PopoverContent>
  </Popover>;
}

/** Render the registered HUD slot without introducing options into legacy projects.
 * @param {object} props @returns {React.JSX.Element|null} */
export function PhysicsOptionsBar(props) {
  if (!props.project?.workflow || props.project.schema_version === 1 || props.preset?.schema_version === 1 ||
      props.project.workflow.id === "legacy-v1-compat") return null;
  return <PhysicsOptionsBarContent {...props}/>;
}

const SERIES = [
  {label: "外温", key: "outside", dash: "2 4"},
  {label: "内壁温", key: "inside", dash: "7 4"},
  {label: "舱温", key: "cabin"},
  {label: "总热载荷", key: "load"},
];

/** Normalize time-history values without turning missing measurements into zeros.
 * @param {object} point @returns {object} */
function reading(point) {
  return {
    time: point.time_s ?? point.t_s,
    outside: point.ambient_c ?? point.ambient_temp_c ?? point.outer_c ?? point.outer_temp_c ?? point.skin_c,
    inside: point.inner_wall_c ?? point.wall_inner_c ?? point.inner_surface_c ?? point.inner_wall_temp_c ?? point.wall_c,
    cabin: point.cabin_c ?? point.cabin_temp_c ?? point.cabin_temperature_c,
    load: point.total_w ?? point.total_heat_w ?? point.heat_load_w ?? point.total_heat_load_w,
  };
}

/** Keep large series and constant traces within a finite padded axis.
 * @param {object[]} rows @param {string[]} keys @returns {number[]} */
function extent(rows, keys) {
  let min = Infinity, max = -Infinity;
  for (const row of rows) for (const key of keys) {
    if (!Number.isFinite(row[key])) continue;
    min = Math.min(min, row[key]);
    max = Math.max(max, row[key]);
  }
  if (!Number.isFinite(min)) return [];
  const pad = (max - min) * .06 || 1;
  return [min - pad, max + pad];
}

/** Plot temperature and power on separate axes against elapsed seconds.
 * @param {object} props @returns {React.JSX.Element|null} */
export function TransientView({current, stale}) {
  const points = current?.transient_series?.points;
  if (!Array.isArray(points) || points.length < 2) return null;
  const rows = points.map(reading).filter(row => Number.isFinite(row.time));
  const first = rows[0]?.time, last = rows.at(-1)?.time;
  if (!(last > first)) return null;
  const temperatures = extent(rows, ["outside", "inside", "cabin"]);
  const watts = extent(rows, ["load"]);
  const curves = SERIES.filter(({key}) => rows.some(row => Number.isFinite(row[key])));
  if (!curves.length) return null;

  /** Restart the stroke after missing values. @param {string} key @returns {string} */
  function pathFor(key) {
    const [low, high] = key === "load" ? watts : temperatures;
    let draw = false;
    return rows.map(row => {
      if (!Number.isFinite(row[key])) { draw = false; return ""; }
      const x = 52 + 252 * (row.time - first) / (last - first);
      const y = 128 - 102 * (row[key] - low) / (high - low);
      const command = draw ? "L" : "M";
      draw = true;
      return command + x.toFixed(2) + "," + y.toFixed(2);
    }).join("");
  }

  return <section className="tc-transient" data-testid="transient-response" aria-label="瞬态响应">
    <header><Activity size={15}/><strong>瞬态响应</strong>{stale && <span>上次结果</span>}</header>
    <svg viewBox="0 0 356 156" role="img" aria-label="温度和总热载荷随时间变化">
      {!!temperatures.length && <text x="52" y="14" className="tc-temp">温度 °C</text>}
      {!!watts.length && <text x="304" y="14" textAnchor="end" className="tc-load">热载荷 W</text>}
      {[0, .5, 1].map(f => <g key={f}>
        <line x1="52" x2="304" y1={26 + f * 102} y2={26 + f * 102}/>
        <line x1={52 + f * 252} x2={52 + f * 252} y1="26" y2="128" strokeDasharray="2 3"/>
        {!!temperatures.length && <text x="47" y={30 + f * 102} textAnchor="end">
          {formatValue(temperatures[1] * (1 - f) + temperatures[0] * f, 1)}
        </text>}
        {!!watts.length && <text x="309" y={30 + f * 102}>
          {formatValue(watts[1] * (1 - f) + watts[0] * f)}
        </text>}
        <text x={52 + f * 252} y="147" textAnchor="middle">{formatValue(first + f * (last - first), 1)} s</text>
      </g>)}
      {curves.map(({key, label, dash}) => <path key={key} data-series={key} className={key === "load" ? "tc-load" : "tc-temp"}
        d={pathFor(key)} fill="none" stroke="currentColor" strokeWidth={dash ? 1.6 : 2.2} strokeDasharray={dash}
        aria-label={label}/>)}
    </svg>
    <div className="tc-transient-legend">
      {curves.map(({key, label, dash}) => <div key={key} className={key === "load" ? "tc-load" : "tc-temp"}>
        <svg width="18" height="6" aria-hidden="true"><path d="M0 3H18" stroke="currentColor" strokeWidth="2" strokeDasharray={dash}/></svg>
        {label}<b>{formatValue(rows.at(-1)[key], 1)} {key === "load" ? "W" : "°C"}</b>
      </div>)}
    </div>
  </section>;
}
