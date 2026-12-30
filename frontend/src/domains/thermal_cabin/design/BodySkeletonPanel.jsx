import React, {useEffect, useState} from "react";
import {ArrowUpRight, ChevronDown, CircleAlert, ClipboardPaste, Plus, SlidersHorizontal, Trash2} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  WorkflowSelect,
} from "@/design-system/index.js";
import {MathSymbol, cleanDisplayLabel} from "../../../workflow/MathSymbol";
import {areaKeys, get, makeRow, rowReferenced, sides} from "../editor/editorModel.js";
import {FuselagePartitionSlider} from "./FuselagePartitionSlider.jsx";
import {useResizableColumns} from "../../../workbench/ui/useResizableColumns.jsx";

const SEGMENT_TABLE_COLUMNS = Object.freeze([
  {key: "name", defaultWidth: 120, minWidth: 84, maxWidth: 240},
  {key: "role", defaultWidth: 102, minWidth: 78, maxWidth: 170},
  {key: "underfloor", defaultWidth: 108, minWidth: 82, maxWidth: 180},
  {key: "start", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "end", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "coverage", defaultWidth: 96, minWidth: 72, maxWidth: 170},
  {key: "zone", defaultWidth: 94, minWidth: 74, maxWidth: 170},
  {key: "basis", defaultWidth: 108, minWidth: 80, maxWidth: 180},
  {key: "given", defaultWidth: 88, minWidth: 68, maxWidth: 140},
  {key: "gross", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "glass", defaultWidth: 76, minWidth: 60, maxWidth: 130},
  {key: "opaque", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "root", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "net", defaultWidth: 78, minWidth: 62, maxWidth: 130},
  {key: "actions", defaultWidth: 76, minWidth: 68, maxWidth: 110, fixed: true},
]);

/** Clean display labels without rewriting source model data or leaking middle dots. @param {unknown} value @returns {string} */
export function cleanText(value) {
  return cleanDisplayLabel(value).replace(/\s+[|/]\s+/g, " ");
}

/** Print finite numbers cleanly without rendering null as zero. @param {?number} n @param {number} [digits] @returns {string} */
export function formatNum(n, digits = 6) {
  return Number.isFinite(n) ? String(Number(n.toFixed(digits))) : "—";
}

/** Map stable entity IDs to readable select pairs. @param {object[]} rows @param {string} [prefix] @returns {Array<[string,string]>} */
export function optionPairs(rows, prefix = "未命名") {
  return (rows ?? []).map((row, i) => [row.id, cleanText(row.label || row.name) || `${prefix} ${i + 1}`]);
}

/**
 * Provide domain-appropriate engineering terminology so non-cabin domains (e.g. equipment_bay)
 * never leak cabin-specific wording into UI labels.
 * @param {object|null|undefined} project
 * @returns {object}
 */
export function getDomainTerms(project) {
  const nonCabin = Boolean(project?.domain_id && project.domain_id !== "thermal_cabin");
  if (nonCabin) {
    return {
      nonCabin: true,
      segment: "区段",
      zoneDefaultTemp: "默认区温",
      convection: "内部对流",
      convectionH: "内部换热系数",
      interior: "内部",
      adjacentH: "邻区换热系数",
      inwardFraction: "向内放热比例",
      secondaryInward: "二次向内放热比例",
      peopleCount: "热源组数",
      perPersonW: "单组基础功耗",
    };
  }
  return {
    nonCabin: false,
    segment: "舱段",
    zoneDefaultTemp: "默认舱温",
    convection: "舱内对流",
    convectionH: "舱内换热系数",
    interior: "舱内",
    adjacentH: "邻舱换热系数",
    inwardFraction: "向舱放热比例",
    secondaryInward: "二次向舱放热比例",
    peopleCount: "人数",
    perPersonW: "人均热量",
  };
}

/** Bauhaus flat section card with hairline header. @param {object} props */
export function DockSection({title, subtitle, badge, actions, path, children, className = ""}) {
  return (
    <section className={["ad-section", className].filter(Boolean).join(" ")} data-path={path}>
      <header className="ad-section-head">
        <div className="ad-section-title-group">
          <h3 className="ad-section-title">{title}</h3>
          {badge != null && <Badge variant="secondary" size="sm">{badge}</Badge>}
          {subtitle && <span className="ad-muted">{subtitle}</span>}
        </div>
        {actions && <div className="ad-section-actions">{actions}</div>}
      </header>
      <div className="ad-section-body">{children}</div>
    </section>
  );
}

/**
 * Modern progressive disclosure card built on Radix Collapsible (zero native details or triangle glyphs).
 * @param {{
 *   title: string,
 *   summaryChips?: string[],
 *   summaryText?: string,
 *   badge?: string,
 *   defaultOpen?: boolean,
 *   forceOpen?: boolean,
 *   path?: string,
 *   className?: string,
 *   children?: React.ReactNode,
 * }} props
 */
export function AdvancedDisclosure({
  title,
  summaryChips = [],
  summaryText = "",
  badge = "",
  defaultOpen = false,
  forceOpen = false,
  path,
  className = "",
  children,
  ...rest
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen || forceOpen));

  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);

  const chips = Array.isArray(summaryChips) ? summaryChips.filter(Boolean) : [];

  return (
    <Collapsible
      className={["ad-disclosure", className].filter(Boolean).join(" ")}
      open={open}
      onOpenChange={setOpen}
      data-path={path}
      data-open={open ? "true" : "false"}
      {...rest}
    >
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="ad-disclosure-trigger">
          <SlidersHorizontal size={13} className="ad-disclosure-icon" aria-hidden="true" />
          <span className="ad-disclosure-title">{title}</span>
          {chips.length > 0 && (
            <span className="ad-disclosure-chips">
              {chips.map((chip, idx) => (
                <span key={`${chip}-${idx}`} className="ad-disclosure-chip">{chip}</span>
              ))}
            </span>
          )}
          {!chips.length && summaryText && (
            <span className="ad-disclosure-summary">{summaryText}</span>
          )}
          {badge && <span className="ad-disclosure-badge">{badge}</span>}
          <ChevronDown size={13} className="ad-disclosure-chevron" aria-hidden="true" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="ad-disclosure-body">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** Collapsible extension container that auto-opens whenever targeted by external focusPath. @param {object} props */
export function DockCollapsible({title, badge = "选填", defaultOpen = false, forceOpen = false, path, children}) {
  return (
    <AdvancedDisclosure
      title={title}
      badge={badge}
      defaultOpen={defaultOpen}
      forceOpen={forceOpen}
      path={path}
      className="ad-collapsible"
    >
      {children}
    </AdvancedDisclosure>
  );
}

/** Label + MathML symbol + refined engineering unit pill (clean typography, zero decorative micro-icons). @param {object} props */
export function DockCaption({label, symbol, unit}) {
  return (
    <span className="ad-caption">
      <span>{label}</span>
      {symbol && <MathSymbol text={symbol} />}
      {unit && <small className="wb-th-unit">{unit}</small>}
    </span>
  );
}

/** Numeric input buffering keystrokes locally and committing deduplicated SI values on blur or Enter. @param {object} props */
export function DockNumberInput({
  value,
  onChange,
  scale = 1,
  min,
  max,
  placeholder = "未填",
  "aria-invalid": externalInvalid,
  ...props
}) {
  const [draft, setDraft] = useState(null);
  const dataPath = props["data-path"];
  const formatted = value == null || !Number.isFinite(value) ? "" : Number((value * scale).toPrecision(12));

  useEffect(() => {
    setDraft(null);
  }, [dataPath, value]);

  function isOutOfRange(siVal) {
    if (!Number.isFinite(siVal)) return true;
    if (min != null && siVal < min) return true;
    if (max != null && siVal > max) return true;
    return false;
  }

  const draftOutOfRange = (() => {
    if (draft === null) return false;
    const trimmed = String(draft).trim();
    if (trimmed === "") return false;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return true;
    return isOutOfRange(parsed / scale);
  })();
  const valueOutOfRange = draft === null && value != null && Number.isFinite(value) && isOutOfRange(value);
  const invalid = Boolean(externalInvalid) || draftOutOfRange || valueOutOfRange;

  function commitDraft(raw) {
    if (raw === null) return;
    const trimmed = String(raw).trim();
    if (trimmed === "") {
      setDraft(null);
      if (value !== null && value !== undefined && value !== "") onChange?.(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const nextSi = parsed / scale;
    if (isOutOfRange(nextSi)) return;
    setDraft(null);
    if (value == null || !Number.isFinite(value) || Math.abs(nextSi - value) > 1e-12) {
      onChange?.(nextSi);
    }
  }

  return (
    <Input
      type="number"
      step="any"
      inputMode="decimal"
      placeholder={placeholder}
      min={min != null ? min * scale : undefined}
      max={max != null ? max * scale : undefined}
      {...props}
      aria-invalid={invalid ? "true" : undefined}
      value={draft ?? formatted}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent?.isComposing) return;
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => commitDraft(draft)}
    />
  );
}

/** Text input buffering keystrokes locally and committing on blur or Enter to prevent per-keystroke model commits. @param {object} props */
function DockTextInput({value, onCommit, placeholder, ...props}) {
  const [draft, setDraft] = useState(null);
  const current = String(value ?? "");

  return (
    <Input
      {...props}
      value={draft ?? current}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent?.isComposing) return;
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => {
        if (draft === null) return;
        const next = draft;
        setDraft(null);
        if (next !== current) onCommit?.(next);
      }}
    />
  );
}

/** Bound engineering field composed strictly from design-system primitives. @param {object} props */
export function DockField({
  ctx,
  path,
  label,
  symbol,
  unit,
  options,
  text = false,
  toggle = false,
  check = false,
  disabled = false,
  cell = false,
  inline = false,
  scale = 1,
  onPaste,
  change,
  fallback,
  optional = false,
  min,
  max,
  placeholder,
}) {
  const raw = get(ctx.project, path);
  const value = raw !== undefined ? raw : fallback;
  const update = change ?? ((next) => ctx.set(path, optional && (next === null || next === "") ? undefined : next));
  const problem = ctx.errors.get(path);
  const isDisabled = disabled || ctx.busy;
  const common = {
    "aria-label": label,
    "aria-invalid": Boolean(problem),
    "data-path": path,
    disabled: isDisabled,
    onPaste,
  };

  let control;
  if (toggle || check) {
    const ToggleComp = check ? Checkbox : Switch;
    control = (
      <ToggleComp
        {...common}
        size={toggle ? "sm" : undefined}
        checked={Boolean(value)}
        onCheckedChange={update}
      />
    );
  } else if (options) {
    const selectOptions = optional ? [["", "未指定"], ...options] : options;
    control = (
      <WorkflowSelect
        {...common}
        compact
        options={selectOptions}
        value={value ?? ""}
        placeholder={placeholder ?? "待选"}
        onChange={update}
      />
    );
  } else if (text) {
    control = (
      <DockTextInput
        {...common}
        value={value}
        placeholder={placeholder ?? (optional ? "选填" : "未填")}
        onCommit={update}
      />
    );
  } else {
    control = (
      <DockNumberInput
        {...common}
        value={value}
        scale={scale}
        min={min}
        max={max}
        placeholder={placeholder ?? (optional ? "选填" : "未填")}
        onChange={update}
      />
    );
  }

  const wrapped = (
    <span className={toggle || check ? "ad-switch-wrap" : "ad-control-wrap"}>
      {control}
      {problem && (
        <AppTooltip label={problem.message} side="top">
          <span className="ad-field-error" aria-label={problem.message}>
            <CircleAlert size={12} aria-hidden="true" />
          </span>
        </AppTooltip>
      )}
    </span>
  );

  if (cell) return wrapped;
  if (inline) {
    return (
      <div className={toggle || check ? "ad-field-inline is-toggle" : "ad-field-inline"}>
        <span className="ad-field-inline-label">
          <span>{label}</span>
          {symbol && <MathSymbol text={symbol} />}
        </span>
        <div
          className={`ad-field-inline-ctrl${unit && !toggle && !check ? " has-unit" : ""}${toggle || check ? " is-toggle" : ""}`}
        >
          {wrapped}
          {unit && !toggle && !check && (
            <span className="ad-inline-unit" aria-hidden="true">{unit}</span>
          )}
        </div>
      </div>
    );
  }
  return (
    <Label className={toggle || check ? "ad-toggle-field" : "ad-field"}>
      <DockCaption label={label} symbol={symbol} unit={unit} />
      {wrapped}
    </Label>
  );
}

/** Modal batch-paste dialog using design-system Textarea (zero raw textarea bypass). @param {object} props */
export function DockPasteDialog({title = "批量粘贴", hint, onImport, disabled = false}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  function handleCommit() {
    const message = onImport(text);
    setError(message || "");
    if (!message) {
      setText("");
      setOpen(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="xs" disabled={disabled}>
          <ClipboardPaste size={12} aria-hidden="true" />
          批量粘贴
        </Button>
      </DialogTrigger>
      <DialogContent className="ad-paste-dialog" aria-describedby={undefined}>
        <DialogTitle>{title}</DialogTitle>
        <p className="ad-muted ad-paste-hint">
          {hint || "支持从 Excel、TSV 或 CSV 直接复制多行多列数据后粘贴写入。"}
        </p>
        <Textarea
          aria-label="表格粘贴数据"
          className="ad-paste-textarea"
          value={text}
          placeholder="粘贴制表符或逗号分隔的数据行..."
          onChange={(e) => setText(e.target.value)}
        />
        {error && <strong role="alert" className="ad-error-text">{error}</strong>}
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>取消</Button>
          <Button type="button" variant="default" size="sm" disabled={!text.trim()} onClick={handleCommit}>
            写入表格
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Segment switcher bar shared by Wall, Floor, and Windows editors. @param {object} props */
export function DockSegmentBar({ctx, actions}) {
  const segments = ctx.model.segments ?? [];
  const currentId = segments[ctx.segmentIndex]?.id ?? "";

  return (
    <div className="ad-segment-bar" data-slot="segment-bar">
      <span className="ad-segment-bar-label">当前{ctx.terms.segment}</span>
      {segments.length > 0 ? (
        <WorkflowSelect
          compact
          data-testid="dock-segment-select"
          aria-label={`切换当前${ctx.terms.segment}`}
          value={currentId}
          options={segments.map((seg, i) => [seg.id, cleanText(seg.name) || `${ctx.terms.segment} ${i + 1}`])}
          onChange={(segId) => {
            const idx = segments.findIndex((s) => s.id === segId);
            if (idx >= 0) ctx.selectSegment(segId, `model.segments.${idx}`);
          }}
        />
      ) : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => ctx.jump("skeleton", "model.segments")}
        >
          前往添加{ctx.terms.segment}
        </Button>
      )}
      {actions && <div className="ad-segment-bar-actions">{actions}</div>}
    </div>
  );
}

/** Check overall area closure identity across segments. @param {object[]} segments @returns {"pass"|"pending"|"fail"} */
function areaClosureState(segments) {
  if (!segments?.length) return "pending";
  let incomplete = false;
  for (const s of segments) {
    const vals = areaKeys.map((k) => s[`area_${k}_m2`]);
    if (vals.some((v) => v < 0)) return "fail";
    if (!vals.every(Number.isFinite)) {
      incomplete = true;
      continue;
    }
    const [gross, glass, opaque, root, net] = vals;
    if (Math.abs(gross - glass - opaque) > 1e-8 || Math.abs(opaque - root - net) > 1e-8) return "fail";
  }
  return incomplete ? "pending" : "pass";
}

const LAYOUT_CLASS_OPTIONS = [
  ["auto", "自动推导"],
  ["canopy", "单座式"],
  ["jet", "公务机"],
  ["airliner", "客机"],
];

const CROSS_SECTION_OPTIONS = [
  ["circle", "圆形"],
  ["ellipse", "椭圆"],
  ["double_bubble", "双泡"],
];

const NOSE_PROFILE_OPTIONS = [
  ["ogive", "尖拱 (Ogive)"],
  ["elliptic", "椭圆 (Elliptic)"],
  ["parabolic", "抛物线 (Parabolic)"],
];

const TAIL_CONFIG_OPTIONS = [
  ["auto", "自动"],
  ["conventional", "常规尾翼"],
  ["t-tail", "T 形尾翼"],
];

const UNDERFLOOR_OPTIONS = [
  ["none", "无"],
  ["wingbox_carrythrough", "横穿翼盒"],
  ["cargo_bay", "货舱"],
  ["landing_gear_bay", "起落架舱"],
  ["equipment_bay", "设备舱"],
  ["fuel_tank", "油箱"],
];

const AREA_BASIS_OPTIONS = [
  ["gross_given", "给定毛面积"],
  ["opaque_given", "给定蒙皮面积"],
  ["geometry", "几何推导"],
];

const CABIN_ZONE_GROUP_OPTIONS = [
  ["cockpit", "驾驶舱"],
  ["cabin", "客舱"],
  ["cargo_fwd", "前货舱"],
  ["cargo_aft", "后货舱"],
  ["cargo", "货舱"],
  ["mission", "任务舱"],
  ["equipment", "设备舱"],
  ["crew", "机组区"],
];

const NON_CABIN_ZONE_GROUP_OPTIONS = [
  ["main", "主温区"],
  ["fwd", "前温区"],
  ["mid", "中温区"],
  ["aft", "后温区"],
  ["equipment", "设备区"],
  ["mission", "任务区"],
  ["cargo", "储运区"],
];

const CABIN_ZONE_GROUP_LABELS = Object.freeze({
  cockpit: "驾驶舱",
  flightdeck: "驾驶舱",
  flight_deck: "驾驶舱",
  cabin: "客舱",
  cabin_fwd: "前客舱",
  cabin_mid: "中客舱",
  cabin_aft: "后客舱",
  first: "头等舱",
  first_class: "头等舱",
  business: "商务舱",
  business_class: "商务舱",
  economy: "经济舱",
  economy_front: "经济舱前段",
  economy_fwd: "经济舱前段",
  economy_aft: "经济舱后段",
  economy_rear: "经济舱后段",
  vip: "贵宾舱",
  cargo: "货舱",
  cargo_fwd: "前货舱",
  forward_cargo: "前货舱",
  fwd_cargo: "前货舱",
  cargo_aft: "后货舱",
  rear_cargo: "后货舱",
  aft_cargo: "后货舱",
  mission: "任务舱",
  mission_bay: "任务舱",
  equipment: "设备舱",
  equipment_bay: "设备舱",
  avionics: "航电舱",
  crew: "机组区",
  crew_rest: "机组休息区",
  galley: "厨房区",
  main: "主温区",
  fwd: "前温区",
  forward: "前温区",
  mid: "中温区",
  middle: "中温区",
  aft: "后温区",
  rear: "后温区",
});

const NON_CABIN_ZONE_GROUP_LABELS = Object.freeze({
  main: "主温区",
  fwd: "前温区",
  forward: "前温区",
  mid: "中温区",
  middle: "中温区",
  aft: "后温区",
  rear: "后温区",
  equipment: "设备区",
  equipment_bay: "设备区",
  avionics: "航电区",
  mission: "任务区",
  mission_bay: "任务区",
  cargo: "储运区",
  cargo_fwd: "前储运区",
  forward_cargo: "前储运区",
  fwd_cargo: "前储运区",
  cargo_aft: "后储运区",
  rear_cargo: "后储运区",
  aft_cargo: "后储运区",
  cockpit: "前控区",
  flightdeck: "前控区",
  flight_deck: "前控区",
  cabin: "主控区",
  crew: "值守区",
});

/**
 * Map a schema zone group key (e.g. `cockpit`, `cabin`, `zone:forward-cargo`, `flightdeck`)
 * to a natural Chinese UI label without mutating the stored schema key.
 * @param {unknown} rawGroup
 * @param {boolean} [nonCabin]
 * @returns {string}
 */
export function formatZoneGroupLabel(rawGroup, nonCabin = false) {
  const raw = rawGroup == null ? "" : String(rawGroup).trim();
  if (!raw) return "";
  const stripped = raw.replace(/^zone:/i, "").trim();
  const normalized = stripped.toLowerCase().replace(/[\s-]+/g, "_");
  const table = nonCabin ? NON_CABIN_ZONE_GROUP_LABELS : CABIN_ZONE_GROUP_LABELS;
  return Object.hasOwn(table, normalized) ? table[normalized] : stripped;
}

/**
 * Build zone group select options preserving any existing stored schema key verbatim
 * (including whitespace/prefixed keys) while displaying its natural Chinese label without duplicates.
 * @param {unknown} currentGroup
 * @param {boolean} [nonCabin]
 * @returns {Array<[string, string]>}
 */
export function buildZoneGroupOptions(currentGroup, nonCabin = false) {
  const base = nonCabin ? NON_CABIN_ZONE_GROUP_OPTIONS : CABIN_ZONE_GROUP_OPTIONS;
  const exactKey = currentGroup == null ? "" : String(currentGroup);
  if (!exactKey.trim() || base.some(([key]) => key === exactKey)) return base;
  const label = formatZoneGroupLabel(exactKey, nonCabin);
  const filtered = base.filter(([, text]) => text !== label);
  return [[exactKey, label], ...filtered];
}

/**
 * Standalone Outer Airframe Envelope editor (`model.airframe_envelope`),
 * shared between the right-rail exterior popover and full skeleton panel.
 *
 * @param {{ctx: object}} props
 * @returns {React.JSX.Element}
 */
export function ExteriorEnvelopeSection({ctx}) {
  const {model, resolved} = ctx;
  const frames = optionPairs(model.frame_stations, "框");
  const env = model.airframe_envelope ?? {};
  const envDerived = resolved?.envelope_derived ?? {};
  const noseEnabled = env.nose_section?.enabled !== false;
  const tailEnabled = env.tail_section?.enabled !== false;
  const vtailEnabled = env.vertical_tail_ref?.enabled !== false;

  /** Update a nested key under model.airframe_envelope cleanly without polluting untouched fields. */
  function patchEnvelope(subPath, value) {
    ctx.set(`model.airframe_envelope.${subPath}`, value);
  }

  return (
    <DockSection
      title="全机外轮廓配置"
      path="model.airframe_envelope"
    >
      <div className="ad-inline-grid ad-inline-grid-3">
        <DockField
          ctx={ctx}
          inline
          path="model.airframe_envelope.layout_class"
          label="布局分类"
          options={LAYOUT_CLASS_OPTIONS}
          fallback={env.layout_class ?? "auto"}
          change={(v) => patchEnvelope("layout_class", v)}
        />
        <DockField
          ctx={ctx}
          inline
          path="model.airframe_envelope.cross_section_default"
          label="截面形状"
          options={CROSS_SECTION_OPTIONS}
          fallback={env.cross_section_default ?? envDerived.cross_section_default ?? "circle"}
          change={(v) => patchEnvelope("cross_section_default", v)}
        />
        <DockField
          ctx={ctx}
          inline
          path="model.airframe_envelope.tail_config"
          label="尾翼布局"
          options={TAIL_CONFIG_OPTIONS}
          fallback={env.tail_config ?? "auto"}
          change={(v) => patchEnvelope("tail_config", v)}
        />
      </div>

      <div className="ad-envelope-groups">
        {/* Forward Non-Pressurized Radome */}
        <div className="ad-envelope-card" data-path="model.airframe_envelope.nose_section">
          <div className="ad-envelope-card-head">
            <DockField
              ctx={ctx}
              path="model.airframe_envelope.nose_section.enabled"
              label="前非气密雷达罩（首框前）"
              toggle
              fallback={noseEnabled}
              change={(enabled) => patchEnvelope("nose_section.enabled", enabled)}
            />
          </div>
          {noseEnabled && (
            <div className="ad-inline-grid ad-inline-grid-tight">
              <DockField
                ctx={ctx}
                inline
                optional
                path="model.airframe_envelope.nose_section.length_m"
                label="雷达罩长度"
                unit="m"
                min={0}
                placeholder={envDerived.nose_section?.length_m ? `自动 ${formatNum(envDerived.nose_section.length_m, 2)}` : "自动推导"}
              />
              <DockField
                ctx={ctx}
                inline
                path="model.airframe_envelope.nose_section.profile"
                label="母线形状"
                options={NOSE_PROFILE_OPTIONS}
                fallback={env.nose_section?.profile ?? "ogive"}
                change={(v) => patchEnvelope("nose_section.profile", v)}
              />
            </div>
          )}
        </div>

        {/* Aft Non-Pressurized Tail Cone */}
        <div className="ad-envelope-card" data-path="model.airframe_envelope.tail_section">
          <div className="ad-envelope-card-head">
            <DockField
              ctx={ctx}
              path="model.airframe_envelope.tail_section.enabled"
              label="后非气密尾锥（末框后）"
              toggle
              fallback={tailEnabled}
              change={(enabled) => patchEnvelope("tail_section.enabled", enabled)}
            />
          </div>
          {tailEnabled && (
            <div className="ad-inline-grid ad-inline-grid-tight">
              <DockField
                ctx={ctx}
                inline
                optional
                path="model.airframe_envelope.tail_section.length_m"
                label="尾锥长度"
                unit="m"
                min={0}
                placeholder={envDerived.tail_section?.length_m ? `自动 ${formatNum(envDerived.tail_section.length_m, 2)}` : "自动推导"}
              />
              <DockField
                ctx={ctx}
                inline
                optional
                path="model.airframe_envelope.tail_section.upsweep_deg"
                label="尾锥上翘角"
                unit="°"
                min={0}
                max={28}
                placeholder={Number.isFinite(envDerived.tail_section?.upsweep_deg) ? `自动 ${formatNum(envDerived.tail_section.upsweep_deg, 1)}` : "默认 11"}
              />
            </div>
          )}
        </div>

        {/* Vertical Tail */}
        <div className="ad-envelope-card" data-path="model.airframe_envelope.vertical_tail_ref">
          <div className="ad-envelope-card-head">
            <DockField
              ctx={ctx}
              path="model.airframe_envelope.vertical_tail_ref.enabled"
              label="垂直尾翼（垂尾）"
              toggle
              fallback={vtailEnabled}
              change={(enabled) => patchEnvelope("vertical_tail_ref.enabled", enabled)}
            />
          </div>
          {vtailEnabled && (
            <div className="ad-inline-grid ad-inline-grid-tight">
              <DockField
                ctx={ctx}
                inline
                optional
                path="model.airframe_envelope.vertical_tail_ref.height_m"
                label="垂尾展高"
                unit="m"
                min={0}
                fallback={env.vertical_tail_ref?.height_m ?? env.vertical_tail_ref?.span_m}
                placeholder="自动推导"
              />
              <DockField
                ctx={ctx}
                inline
                optional
                path="model.airframe_envelope.vertical_tail_ref.frame_id"
                label="安装框位"
                options={frames}
                placeholder="自动（末框）"
              />
            </div>
          )}
        </div>
      </div>
    </DockSection>
  );
}

/**
 * Panel 1: Body Skeleton & Compartment Partitioning (`BodySkeletonPanel`).
 * Combines model metadata, `airframe_envelope` geometry controls, temperature zones,
 * merged segment structure + area closure table, and end/interzone partitions.
 *
 * @param {{ctx: object, hideExteriorEnvelope?: boolean}} props
 * @returns {React.JSX.Element}
 */
export function BodySkeletonPanel({ctx, hideExteriorEnvelope = false, onOpenSegment}) {
  const {project, model, resolved, terms} = ctx;
  const frames = optionPairs(model.frame_stations, "框");
  const zones = optionPairs(model.zones, "温区");
  const zoneOptions = [["", "外部边界"], ...zones];

  const segmentRoleOptions = terms.nonCabin
    ? [
        ["auto", "自动"],
        ["radome", "前非气密段"],
        ["equipment_bay", "设备区段"],
        ["cargo_fwd", "前储运区"],
        ["cargo_aft", "后储运区"],
        ["tail_cone", "后尾段"],
      ]
    : [
        ["auto", "自动"],
        ["radome", "雷达罩"],
        ["cockpit", "驾驶舱"],
        ["cabin_fwd", "前客舱"],
        ["cabin_mid", "中客舱"],
        ["cabin_aft", "后客舱"],
        ["cargo_fwd", "前货舱"],
        ["cargo_aft", "后货舱"],
        ["tail_cone", "尾锥"],
        ["equipment_bay", "设备舱"],
      ];

  const zoneExtTarget = /^model\.zones\.\d+\.(volume_m3|pressure_pa|equipment_thermal_mass_j_k)$/.test(ctx.focusTarget ?? "");
  const partExtTarget = /^model\.partitions\.\d+\.(perimeter_m|edge_fin_geometry|adjacent_h_w_m2_k|metal_conductivity_w_m_k|insulation_conductivity_w_m_k)$/.test(ctx.focusTarget ?? "");

  const closureState = areaClosureState(resolved.segments);
  const segCols = useResizableColumns({
    storageKey: "wb:col-widths:segments-table:v1",
    columns: SEGMENT_TABLE_COLUMNS,
  });

  return (
    <div className="ad-panel-stack" data-testid="panel-skeleton">
      {/* 1. Model Identity, Datum & Visual Fuselage Partition Slider */}
      <DockSection
        title="机型标识与整体分舱"
        actions={
          <div className="ad-inline-badges">
            <Badge variant="secondary" size="sm">
              {model.frame_stations.length} 框，全长 {formatNum(resolved.length_m, 3)} m
            </Badge>
          </div>
        }
      >
        <div className="ad-inline-grid ad-inline-grid-id">
          <DockField ctx={ctx} inline path="model.name" label="机型名称" text />
          <DockField ctx={ctx} inline path="model.reference_datum_m" label="基准站位" symbol="x_0" unit="m" />
        </div>
        <FuselagePartitionSlider
          ctx={ctx}
          showLengthScale
          onSelectSegment={(seg, idx) => {
            ctx.selectSegment(seg.id, `model.segments.${idx}`);
            onOpenSegment?.(seg, idx);
          }}
        />
      </DockSection>

      {/* 2. Full Airframe Outer Envelope (model.airframe_envelope) */}
      {!hideExteriorEnvelope && <ExteriorEnvelopeSection ctx={ctx} />}

      {/* 3. Temperature Zones */}
      <DockSection
        title="温区定义"
        badge={`${model.zones.length} 温区`}
        path="model.zones"
        actions={
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={ctx.busy}
            onClick={() => ctx.set("model.zones", [...model.zones, makeRow("zones", model.zones.length)])}
          >
            <Plus size={12} aria-hidden="true" />
            新增温区
          </Button>
        }
      >
        <div className="ad-table-wrap">
          <Table aria-label="温区表" className="ad-table">
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">温区名称</TableHead>
                <TableHead><DockCaption label={terms.zoneDefaultTemp} unit="°C" /></TableHead>
                <TableHead>分组</TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!model.zones.length && (
                <TableRow>
                  <TableCell colSpan={4} className="ad-table-empty">暂无温区，请点击右上角新增</TableCell>
                </TableRow>
              )}
              {model.zones.map((zone, i) => {
                const base = `model.zones.${i}`;
                const blocked = rowReferenced(project, zone);
                return (
                  <TableRow key={zone.id ?? i} data-path={base}>
                    <TableCell className="ad-sticky-left">
                      <DockField ctx={ctx} cell path={`${base}.name`} label="温区名称" text />
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell optional path={`${base}.default_temp_c`} label={terms.zoneDefaultTemp} />
                    </TableCell>
                    <TableCell>
                      <DockField
                        ctx={ctx}
                        cell
                        optional
                        path={`${base}.group`}
                        label="温区分组"
                        options={buildZoneGroupOptions(zone.group, terms.nonCabin)}
                      />
                    </TableCell>
                    <TableCell className="ad-sticky-right">
                      <AppTooltip label={blocked ? `已被${terms.segment}或热源引用，无法删除` : "删除温区"} side="top">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="ad-delete-btn"
                          disabled={ctx.busy || blocked}
                          aria-label={`删除温区 ${cleanText(zone.name) || i + 1}`}
                          onClick={() => ctx.set("model.zones", model.zones.filter((_, idx) => idx !== i))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </AppTooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <DockCollapsible title="温区体积、压差与热容" forceOpen={zoneExtTarget}>
          {model.zones.length ? (
            <div className="ad-table-wrap">
              <Table aria-label="温区扩展参数" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">温区</TableHead>
                    <TableHead><DockCaption label="容积" unit="m³" /></TableHead>
                    <TableHead><DockCaption label="压力" unit="Pa" /></TableHead>
                    <TableHead><DockCaption label="设备热容" unit="J/K" /></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {model.zones.map((zone, i) => {
                    const base = `model.zones.${i}`;
                    return (
                      <TableRow key={zone.id ?? i} data-path={base}>
                        <TableCell className="ad-sticky-left ad-cell-label">{cleanText(zone.name) || `温区 ${i + 1}`}</TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.volume_m3`} label="容积" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.pressure_pa`} label="压力" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.equipment_thermal_mass_j_k`} label="设备热容" min={0} /></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="ad-empty-note">暂无温区</div>
          )}
        </DockCollapsible>
      </DockSection>

      {/* 4. Merged Segments Structure + Area Breakdown Table */}
      <DockSection
        title={`${terms.segment}结构与面积`}
        badge={`${model.segments.length} ${terms.segment}`}
        path="model.segments"
        actions={
          <div className="ad-section-actions">
            {closureState === "fail" && (
              <Badge
                variant="outline"
                size="sm"
                className="ad-status-badge is-fail"
                data-testid="area-closure-status"
              >
                面积有负值
              </Badge>
            )}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={ctx.busy}
              onClick={() => ctx.set("model.segments", [...model.segments, makeRow("segments", model.segments.length)])}
            >
              <Plus size={12} aria-hidden="true" />
              新增{terms.segment}
            </Button>
          </div>
        }
      >
        {/* Area Breakdown Totals Strip */}
        <div className="ad-metrics-strip" data-testid="area-closure-totals">
          {areaKeys.map((key, idx) => {
            const val = resolved.totals?.[`area_${key}_m2`];
            const labels = ["总面积", "窗面积", "蒙皮面积", "框桁占用", "蒙皮净面积"];
            return (
              <div key={key} className="ad-metric-cell" data-invalid={val < 0 ? "true" : undefined}>
                <span className="ad-metric-label">
                  <MathSymbol text={`A_${key}`} /> {labels[idx]}
                </span>
                <strong className="ad-metric-value">{formatNum(val, 3)} m²</strong>
              </div>
            );
          })}
        </div>

        <div className="ad-table-wrap">
          <Table aria-label={`${terms.segment}结构与面积表`} className="ad-table ad-wide-table wb-resizable-table">
            {segCols.renderColGroup()}
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">{terms.segment}名{segCols.renderResizeHandle("name", `${terms.segment}名`)}</TableHead>
                <TableHead>{terms.segment}类型{segCols.renderResizeHandle("role", `${terms.segment}类型`)}</TableHead>
                <TableHead>地板下方结构{segCols.renderResizeHandle("underfloor", "地板下方结构")}</TableHead>
                <TableHead>起框{segCols.renderResizeHandle("start", "起框")}</TableHead>
                <TableHead>止框{segCols.renderResizeHandle("end", "止框")}</TableHead>
                <TableHead>周向范围{segCols.renderResizeHandle("coverage", "周向范围")}</TableHead>
                <TableHead>温区{segCols.renderResizeHandle("zone", "温区")}</TableHead>
                <TableHead>面积计算方式{segCols.renderResizeHandle("basis", "面积计算方式")}</TableHead>
                <TableHead><DockCaption label="给定面积" unit="m²" />{segCols.renderResizeHandle("given", "给定面积")}</TableHead>
                <TableHead><DockCaption label="" symbol="A_{gross}" unit="m²" />{segCols.renderResizeHandle("gross", "总面积")}</TableHead>
                <TableHead><DockCaption label="" symbol="A_{glass}" unit="m²" />{segCols.renderResizeHandle("glass", "窗面积")}</TableHead>
                <TableHead><DockCaption label="" symbol="A_{opaque}" unit="m²" />{segCols.renderResizeHandle("opaque", "蒙皮面积")}</TableHead>
                <TableHead><DockCaption label="" symbol="A_{root}" unit="m²" />{segCols.renderResizeHandle("root", "框桁占用")}</TableHead>
                <TableHead><DockCaption label="" symbol="A_{net}" unit="m²" />{segCols.renderResizeHandle("net", "蒙皮净面积")}</TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!model.segments.length && (
                <TableRow>
                  <TableCell colSpan={15} className="ad-table-empty">暂无{terms.segment}，请点击右上角新增</TableCell>
                </TableRow>
              )}
              {model.segments.map((seg, i) => {
                const base = `model.segments.${i}`;
                const resSeg = resolved.segments?.[i];
                const blocked = rowReferenced(project, seg);
                const isSelected = ctx.activePartId === seg.id || ctx.segment?.id === seg.id;
                return (
                  <TableRow
                    key={seg.id ?? i}
                    data-path={base}
                    data-state={isSelected ? "selected" : undefined}
                    onClick={() => ctx.pickPart("segments", seg.id, base, {stayInOverview: true})}
                  >
                    <TableCell className="ad-sticky-left">
                      <DockField ctx={ctx} cell path={`${base}.name`} label={`${terms.segment}名称`} text />
                    </TableCell>
                    <TableCell>
                      <DockField
                        ctx={ctx}
                        cell
                        optional
                        path={`${base}.role`}
                        label={`${terms.segment}类型`}
                        options={segmentRoleOptions}
                        fallback={seg.role ?? "auto"}
                      />
                    </TableCell>
                    <TableCell>
                      <DockField
                        ctx={ctx}
                        cell
                        optional
                        path={`${base}.underfloor_feature`}
                        label="地板下方结构"
                        options={UNDERFLOOR_OPTIONS}
                        fallback={seg.underfloor_feature ?? "none"}
                      />
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell path={`${base}.bounds.start_frame_id`} label="起框" options={frames} />
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell path={`${base}.bounds.end_frame_id`} label="止框" options={frames} />
                    </TableCell>
                    <TableCell>
                      <div className="ad-coverage-cell">
                        <DockField
                          ctx={ctx}
                          cell
                          path={`${base}.bounds.coverage`}
                          label="周向范围"
                          options={[...sides, ["sector", "扇区"]]}
                        />
                        {seg.bounds?.coverage === "sector" && (
                          <DockField
                            ctx={ctx}
                            cell
                            path={`${base}.bounds.sector_fraction`}
                            label="扇区占比"
                            min={0}
                            max={1}
                            placeholder="占比"
                          />
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell path={`${base}.zone_id`} label="温区" options={zones} />
                    </TableCell>
                    <TableCell>
                      <DockField
                        ctx={ctx}
                        cell
                        path={`${base}.skin_area.basis`}
                        label="面积计算方式"
                        options={AREA_BASIS_OPTIONS}
                      />
                    </TableCell>
                    <TableCell>
                      <DockField
                        ctx={ctx}
                        cell
                        path={`${base}.skin_area.value_m2`}
                        label="给定面积"
                        min={0}
                        disabled={seg.skin_area?.basis === "geometry"}
                      />
                    </TableCell>
                    <TableCell className="ad-derived-cell">{formatNum(resSeg?.area_gross_m2, 3)}</TableCell>
                    <TableCell className="ad-derived-cell">
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="ad-link-cell"
                        data-testid={`jump-windows-${i}`}
                        aria-label={`查看 ${cleanText(seg.name) || i + 1} 舷窗与风挡`}
                        onClick={(e) => {
                          e.stopPropagation();
                          ctx.selectSegment(seg.id, `${base}.windows`);
                          ctx.jump("floor_glazing", `${base}.windows`);
                        }}
                      >
                        {formatNum(resSeg?.area_glass_m2, 3)}
                      </Button>
                    </TableCell>
                    <TableCell className={resSeg?.area_opaque_m2 < 0 ? "ad-derived-cell ad-error-text" : "ad-derived-cell"}>
                      {formatNum(resSeg?.area_opaque_m2, 3)}
                    </TableCell>
                    <TableCell className="ad-derived-cell">{formatNum(resSeg?.area_root_m2, 3)}</TableCell>
                    <TableCell className={resSeg?.area_net_m2 < 0 ? "ad-derived-cell ad-error-text" : "ad-derived-cell"}>
                      {formatNum(resSeg?.area_net_m2, 3)}
                    </TableCell>
                    <TableCell className="ad-sticky-right" onClick={(e) => e.stopPropagation()}>
                      <div className="ad-row-tools">
                        <AppTooltip label="进入单舱编辑" side="top">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid={`open-segment-${seg.id}`}
                            aria-label={`进入 ${cleanText(seg.name) || i + 1} 单舱编辑`}
                            onClick={() => {
                              ctx.selectSegment(seg.id, base);
                              onOpenSegment?.(seg, i);
                            }}
                          >
                            <ArrowUpRight size={12} aria-hidden="true" />
                          </Button>
                        </AppTooltip>
                        <AppTooltip label={blocked ? "已被热源或防冰引用，无法删除" : `删除${terms.segment}`} side="top">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="ad-delete-btn"
                            disabled={ctx.busy || blocked}
                            aria-label={`删除 ${cleanText(seg.name) || i + 1}`}
                            onClick={() => ctx.set("model.segments", model.segments.filter((_, idx) => idx !== i))}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </AppTooltip>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </DockSection>

      {/* 5. End Bulkheads & Interzone Partitions */}
      <DockSection
        title="端隔板与温区隔板"
        badge={`${model.partitions.length} 隔板`}
        path="model.partitions"
        actions={
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={ctx.busy}
            onClick={() => ctx.set("model.partitions", [...model.partitions, makeRow("partitions", model.partitions.length)])}
          >
            <Plus size={12} aria-hidden="true" />
            新增隔板
          </Button>
        }
      >
        <div className="ad-table-wrap">
          <Table aria-label="端隔板与温区隔板表" className="ad-table">
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">隔板名称</TableHead>
                <TableHead>所在框</TableHead>
                <TableHead>侧别</TableHead>
                <TableHead>左温区</TableHead>
                <TableHead>右温区</TableHead>
                <TableHead><DockCaption label="面积" unit="m²" /></TableHead>
                <TableHead><DockCaption label="板厚" unit="m" /></TableHead>
                <TableHead><DockCaption label="导热系数" unit="W/(m K)" /></TableHead>
                <TableHead><DockCaption label="隔热厚度" unit="m" /></TableHead>
                <TableHead><DockCaption label="隔热导热" unit="W/(m K)" /></TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!model.partitions.length && (
                <TableRow>
                  <TableCell colSpan={11} className="ad-table-empty">暂无隔板，请点击右上角新增</TableCell>
                </TableRow>
              )}
              {model.partitions.map((part, i) => {
                const base = `model.partitions.${i}`;
                const isSelected = ctx.activePartId === part.id;
                return (
                  <TableRow
                    key={part.id ?? i}
                    data-path={base}
                    data-state={isSelected ? "selected" : undefined}
                    onClick={() => ctx.pickPart("bulkheads", part.id, base)}
                  >
                    <TableCell className="ad-sticky-left">
                      <DockField ctx={ctx} cell path={`${base}.name`} label="隔板名称" text />
                    </TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.frame_id`} label="所在框" options={frames} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.side`} label="侧别" options={sides} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.left_zone_id`} label="左温区" options={zoneOptions} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.right_zone_id`} label="右温区" options={zoneOptions} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.area_m2`} label="隔板面积" min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.thickness_m`} label="板厚" min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.conductivity_w_m_k`} label="板导热系数" min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.insulation_m`} label="隔热厚度" min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.insulation_k`} label="隔热导热系数" min={0} /></TableCell>
                    <TableCell className="ad-sticky-right">
                      <AppTooltip label="删除隔板" side="top">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="ad-delete-btn"
                          disabled={ctx.busy}
                          aria-label={`删除隔板 ${cleanText(part.name) || i + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            ctx.set("model.partitions", model.partitions.filter((_, idx) => idx !== i));
                          }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </AppTooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <DockCollapsible title="隔板边缘肋片与物性" forceOpen={partExtTarget}>
          {model.partitions.length ? (
            <div className="ad-table-wrap">
              <Table aria-label="隔板边缘肋片扩展物性" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">隔板</TableHead>
                    <TableHead><DockCaption label="周长" symbol="u" unit="m" /></TableHead>
                    <TableHead>边缘肋片形式</TableHead>
                    <TableHead><DockCaption label={terms.adjacentH} symbol="h_a" unit="W/(m² K)" /></TableHead>
                    <TableHead><DockCaption label="金属导热" unit="W/(m K)" /></TableHead>
                    <TableHead><DockCaption label="隔热导热" unit="W/(m K)" /></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {model.partitions.map((part, i) => {
                    const base = `model.partitions.${i}`;
                    return (
                      <TableRow key={part.id ?? i} data-path={base}>
                        <TableCell className="ad-sticky-left ad-cell-label">{cleanText(part.name) || `隔板 ${i + 1}`}</TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.perimeter_m`} label="隔板周长" min={0} /></TableCell>
                        <TableCell>
                          <DockField
                            ctx={ctx}
                            cell
                            optional
                            path={`${base}.edge_fin_geometry`}
                            label="边缘肋片形式"
                            options={[["strip", "条带"], ["circular", "圆形"], ["rectangular", "矩形"]]}
                          />
                        </TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.adjacent_h_w_m2_k`} label={terms.adjacentH} min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.metal_conductivity_w_m_k`} label="金属导热系数" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.insulation_conductivity_w_m_k`} label="隔热层导热系数" min={0} /></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="ad-empty-note">暂无隔板</div>
          )}
        </DockCollapsible>
      </DockSection>
    </div>
  );
}
