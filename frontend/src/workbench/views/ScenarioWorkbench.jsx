import React, {Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Download,
  Layers,
  Maximize2,
  Minimize2,
  Package,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  FlatNumeric,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  WorkflowSelect,
} from "@/design-system/index.js";
import {envelopeExtremes, joinScenarios} from "../../workflow/envelopeModel.js";
import {parseScenarioCsv, serializeScenarioCsv} from "../../workflow/scenarioCsv.js";
import {formatValue} from "../../workflow/values.js";
import {ScenarioPackPicker} from "./UnifiedCaseList.jsx";
import {HandoffBatchGeneratorDialog} from "./HandoffBatchGeneratorDialog.jsx";
import {useResizableColumns} from "../ui/useResizableColumns.jsx";
import {
  DEFAULT_LUMPED_RECOVERY_F,
  machToSpeed,
  resolveOperatingPoint,
  speedToMach,
} from "../state/scenarioPhysics.js";
import "./scenario-workbench.css";

const SCENARIO_TABLE_COLUMNS = Object.freeze([
  {key: "label", defaultWidth: 162, minWidth: 112, maxWidth: 320},
  {key: "mode", defaultWidth: 74, minWidth: 58, maxWidth: 120},
  {key: "ambient", defaultWidth: 96, minWidth: 74, maxWidth: 180},
  {key: "altitude", defaultWidth: 82, minWidth: 62, maxWidth: 140},
  {key: "speed", defaultWidth: 80, minWidth: 62, maxWidth: 140},
  {key: "derived", defaultWidth: 158, minWidth: 110, maxWidth: 280},
  {key: "cabin", defaultWidth: 74, minWidth: 58, maxWidth: 130},
  {key: "load", defaultWidth: 98, minWidth: 74, maxWidth: 170},
  {key: "actions", defaultWidth: 78, minWidth: 72, maxWidth: 110, fixed: true},
]);

const SCOPE_OPTIONS = Object.freeze([
  {value: "all", label: "全部"},
  {value: "flight", label: "空中"},
  {value: "ground", label: "地面"},
  {value: "extreme", label: "极值"},
  {value: "pending", label: "待计算"},
]);

const SPEED_UNIT_OPTIONS = Object.freeze([
  {value: "mach", label: "Ma"},
  {value: "tas_ms", label: "m/s"},
  {value: "tas_kmh", label: "km/h"},
  {value: "tas_kt", label: "kt"},
]);

const SPEED_UNIT_META = Object.freeze({
  mach: {label: "Ma", digits: 3},
  tas_ms: {label: "m/s", digits: 1},
  tas_kmh: {label: "km/h", digits: 1},
  tas_kt: {label: "kt", digits: 1},
});

const MODE_OPTIONS = Object.freeze([
  {value: "flight", label: "空中"},
  {value: "ground", label: "地面"},
]);

const RF_MODE_OPTIONS = Object.freeze([
  {value: "fixed", label: "固定值 0.18"},
  {value: "handoff_table", label: "按高度查表"},
  {value: "handoff_poly", label: "曲线拟合"},
]);

const SKIN_MODE_OPTIONS = Object.freeze([
  {value: "recovery", label: "按气动加热自动计算"},
  {value: "ambient", label: "等于外界气温"},
  {value: "specified", label: "手动输入"},
]);

const AMBIENT_MODE_OPTIONS = Object.freeze([
  {value: "specified", label: "指定温度"},
  {value: "isa_offset", label: "ISA 偏移"},
]);

const RF_SOURCE_LABELS = Object.freeze({
  fixed: "固定值",
  handoff_table: "按高度查表",
  handoff_table_fallback: "低空查表",
  handoff_poly: "曲线拟合",
  "high_altitude_0.18": "高空固定 0.18",
  "cold_fixed_0.18": "冷天固定 0.18",
});

const SKIN_SOURCE_LABELS = Object.freeze({
  flight_recovery: "气动加热计算",
  ground_envelope: "地面日照计算",
  ambient_c: "等于外界气温",
  explicit_skin_c: "手动输入",
});

const SOLAR_SOURCE_LABELS = Object.freeze({
  handoff_formula_12: "标准日照模型",
  handoff_cold_zero: "冷天不计日照",
  specified: "手动输入",
});

/** Format signed heat load values cleanly. */
function formatSignedLoad(value) {
  if (!Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${formatValue(value, 1)}`;
}

/**
 * Resolve drawer expansion, active detail tab, and ambient popover state for a diagnostic focus path.
 * Ensures cross-row diagnostic jumps always reset the drawer tab deterministically (never inheriting
 * a previous row's `telemetry` tab) while keeping ambient popovers open for ambient fields.
 *
 * @param {string|null|undefined} rawField
 * @param {string} targetScenarioId
 * @returns {{ field: string|null, expandedId: string, detailTab: "zones"|"advanced", openAmbientRowId: string|null }}
 */
export function resolveDiagnosticDrawerState(rawField, targetScenarioId) {
  let field = rawField || null;
  if (rawField === "mach") field = "speed_value";
  else if (rawField && rawField.startsWith("cabin_temp_overrides_c.")) {
    field = "zone_temperatures." + rawField.slice("cabin_temp_overrides_c.".length);
  }
  const detailTab = field && field.startsWith("zone_temperatures.") ? "zones" : "advanced";
  const openAmbientRowId = field && ["ambient_c", "isa_delta_c", "ambient_mode", "weather"].includes(field)
    ? targetScenarioId
    : null;
  return {field, expandedId: targetScenarioId, detailTab, openAmbientRowId};
}

/**
 * Apply a shallow field patch to a single scenario row with mode-transition defaults.
 * Switching a scenario from `ground` -> `flight` defaults `mach` to `0.5` and, when
 * `recovery_factor_mode` is unset, defaults to lumped fixed `0.18` without altering
 * existing flight scenarios or legacy handoff_table rows.
 *
 * @param {Record<string, any>} row
 * @param {Record<string, any>} patch
 * @param {number} [defaultRecoveryF=DEFAULT_LUMPED_RECOVERY_F]
 * @returns {Record<string, any>}
 */
export function applyScenarioRowPatch(row, patch, defaultRecoveryF = DEFAULT_LUMPED_RECOVERY_F) {
  const merged = {...row, id: row.id};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  if (patch.mode === "ground") {
    merged.mach = null;
    if ("speed_value" in merged) delete merged.speed_value;
    if ("speed_mode" in merged) delete merged.speed_mode;
  } else if (patch.mode === "flight" && row.mode === "ground") {
    merged.mach = merged.mach ?? 0.5;
    if (merged.recovery_factor_mode == null) {
      merged.recovery_factor_mode = "fixed";
      merged.recovery_factor = merged.recovery_factor ?? defaultRecoveryF;
    }
  }
  return merged;
}

/** Generate a stable client-side scenario UUID. */
function nextScenarioId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `sc-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Download raw scenario inputs as UTF-8 CSV. */
function downloadScenariosCsv(scenarios) {
  const blob = new Blob([serializeScenarioCsv(scenarios)], {type: "text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "scenarios.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Local-draft text input that commits atomically on blur or Enter and cancels on Escape.
 */
function CommitTextInput({value, disabled, className, placeholder, "aria-label": ariaLabel, "data-field": dataField, onCommit}) {
  const [draft, setDraft] = useState(null);
  return (
    <Input
      type="text"
      size="sm"
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-field={dataField}
      className={className}
      value={draft ?? value ?? ""}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent?.isComposing) return;
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => {
        if (draft === null) return;
        const next = draft.trim();
        setDraft(null);
        if (next && next !== value) onCommit(next);
      }}
    />
  );
}

/**
 * Local-draft numeric input that commits only valid finite numbers on blur or Enter.
 */
function CommitNumberInput({
  value,
  disabled,
  allowEmpty = false,
  min,
  max,
  digits,
  className,
  placeholder,
  "aria-label": ariaLabel,
  "data-field": dataField,
  onCommit,
  onError,
}) {
  const [draft, setDraft] = useState(null);
  const display = draft !== null
    ? draft
    : value === null || value === undefined || value === ""
      ? ""
      : digits !== undefined && Number.isFinite(Number(value))
        ? Number(Number(value).toFixed(digits)).toString()
        : String(value);

  return (
    <Input
      type="number"
      step="any"
      size="sm"
      min={min}
      max={max}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-field={dataField}
      className={className}
      value={display}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent?.isComposing) return;
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => {
        if (draft === null) return;
        const raw = draft.trim();
        setDraft(null);
        if (raw === "") {
          if (allowEmpty) {
            if (value !== null && value !== undefined && value !== "") onCommit(null);
          }
          return;
        }
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          onError?.(`${ariaLabel || "数值"}必须为有限数字`);
          return;
        }
        if (min !== undefined && num < min) {
          onError?.(`${ariaLabel || "数值"}不能小于 ${min}`);
          return;
        }
        if (max !== undefined && num > max) {
          onError?.(`${ariaLabel || "数值"}不能大于 ${max}`);
          return;
        }
        const prevEmpty = value === null || value === undefined || value === "";
        if (prevEmpty || num !== Number(value)) onCommit(num);
      }}
    />
  );
}

/**
 * Popover inline editor for switching a scenario between specified ambient temperature
 * and ISA delta offset mode.
 */
function AmbientEditorCell({scenario, resolved, disabled, open, onOpenChange, onPatch, onError}) {
  const isIsa = scenario.ambient_mode === "isa_offset";
  const label = isIsa
    ? `ISA${(scenario.isa_delta_c ?? 0) >= 0 ? "+" : ""}${formatValue(scenario.isa_delta_c ?? 0, 1)}`
    : `${scenario.weather || "自定义"} ${resolved ? formatValue(resolved.T_env_c, 1) : formatValue(scenario.ambient_c, 1)}°C`;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          className="wb-sw-ambient-trigger"
          data-ambient-trigger-for={scenario.id}
          aria-label={`编辑天气与环境温度 ${scenario.label || scenario.id}`}
          onClick={(e) => e.stopPropagation()}
        >
          <span>{label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="wb-sw-ambient-pop"
        data-ambient-popover-for={scenario.id}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wb-sw-ambient-pop-row">
          <Label>温度方式</Label>
          <SegmentedControl
            aria-label="温度方式"
            size="xs"
            data-field="ambient_mode"
            value={isIsa ? "isa_offset" : "specified"}
            onValueChange={(nextMode) => {
              if (nextMode === "isa_offset") {
                const delta = resolved ? Number(resolved.isa_delta_c.toFixed(2)) : 0;
                onPatch({ambient_mode: "isa_offset", isa_delta_c: delta});
              } else {
                const amb = resolved ? Number(resolved.T_env_c.toFixed(2)) : (scenario.ambient_c ?? 15);
                onPatch({ambient_mode: "specified", ambient_c: amb});
              }
            }}
            options={AMBIENT_MODE_OPTIONS}
          />
        </div>

        <div className="wb-sw-ambient-pop-row">
          <Label>天气标签</Label>
          <CommitTextInput
            value={scenario.weather ?? ""}
            disabled={disabled}
            aria-label="天气标签"
            data-field="weather"
            placeholder="如 ISA+25"
            onCommit={(weather) => onPatch({weather})}
          />
        </div>

        {isIsa ? (
          <div className="wb-sw-ambient-pop-row">
            <Label>ISA 温差 (°C)</Label>
            <CommitNumberInput
              value={scenario.isa_delta_c ?? 0}
              min={-120}
              max={120}
              disabled={disabled}
              aria-label="ISA 温差"
              data-field="isa_delta_c"
              onCommit={(isaDeltaC) => onPatch({isa_delta_c: isaDeltaC})}
              onError={onError}
            />
          </div>
        ) : (
          <div className="wb-sw-ambient-pop-row">
            <Label>外界气温 (°C)</Label>
            <CommitNumberInput
              value={scenario.ambient_c}
              min={-273.15}
              max={200}
              disabled={disabled}
              aria-label="外界气温"
              data-field="ambient_c"
              onCommit={(ambientC) => onPatch({ambient_c: ambientC})}
              onError={onError}
            />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Memoize operating-point physics resolution by immutable scenario object reference so editing 1 row never recomputes all 82. */
const operatingPointCache = new WeakMap();

/** Resolve operating point with WeakMap memoization. @param {object} raw */
function resolveOperatingPointCached(raw) {
  if (raw && typeof raw === "object") {
    const cached = operatingPointCache.get(raw);
    if (cached) return cached;
    let entry;
    try {
      entry = {resolved: resolveOperatingPoint(raw), resolveError: ""};
    } catch (cause) {
      entry = {resolved: null, resolveError: cause?.message || "物理推导失败"};
    }
    operatingPointCache.set(raw, entry);
    return entry;
  }
  try {
    return {resolved: resolveOperatingPoint(raw), resolveError: ""};
  } catch (cause) {
    return {resolved: null, resolveError: cause?.message || "物理推导失败"};
  }
}

/** Memoized scenario row + optional expanded detail drawer so editing/expanding 1 row skips reconciling sibling rows. */
const ScenarioRow = memo(function ScenarioRow({
  raw,
  joined,
  resolved,
  resolveError,
  zones,
  readOnly,
  stale,
  speedUnit,
  unitMeta,
  canDelete,
  isExpanded,
  detailTab,
  onDetailTabChange,
  isActive,
  isHovered,
  isAmbientOpen,
  onToggleExpand,
  onToggleAmbient,
  onPatchScenario,
  onPatchZoneTemperature,
  onDuplicateScenario,
  onDeleteScenario,
  onSelectCase,
  onHoverCase,
  onError,
}) {
  const id = raw.id;
  const isFlight = raw.mode === "flight";
  const rfMode = raw.recovery_factor_mode ?? "handoff_table";
  const machValue = resolved?.mach ?? raw.mach ?? 0;
  const ambientC = resolved?.T_env_c ?? raw.ambient_c ?? 15;
  const displaySpeed = isFlight ? machToSpeed(machValue, speedUnit, ambientC) : null;
  const skinTone = resolved
    ? resolved.T_skin_c < 0
      ? "cold"
      : resolved.T_skin_c > 35
        ? "hot"
        : "neutral"
    : "neutral";
  const rowStale = Boolean(stale || joined.pending || !Number.isFinite(joined.total_w));
  const loadTone = rowStale
    ? "pending"
    : joined.total_w < 0
      ? "cold"
      : joined.total_w > 0
        ? "hot"
        : "neutral";
  const detailTabOptions = zones.length > 0
    ? [
      {value: "zones", label: "分舱舱温"},
      {value: "advanced", label: "高级计算参数"},
      {value: "telemetry", label: "计算明细"},
    ]
    : [
      {value: "advanced", label: "高级计算参数"},
      {value: "telemetry", label: "计算明细"},
    ];
  const activeDetailTab = zones.length > 0
    ? (detailTab || "advanced")
    : (detailTab === "zones" ? "advanced" : (detailTab || "advanced"));

  return (
    <Fragment>
      <TableRow
        className="wb-sw-row"
        data-scenario-id={id}
        data-active={isActive ? "true" : undefined}
        data-hovered={isHovered ? "true" : undefined}
        data-expanded={isExpanded ? "true" : undefined}
        aria-current={isActive ? "true" : undefined}
        onMouseEnter={onHoverCase ? () => onHoverCase(id) : undefined}
        onMouseLeave={onHoverCase ? () => onHoverCase(null) : undefined}
      >
        {/* Label */}
        <TableCell className="wb-sw-cell-name">
          <CommitTextInput
            value={String(raw.label || id).replace(/\s*[|\u00b7]\s*/g, " ").trim()}
            disabled={readOnly}
            className="wb-sw-cell-input"
            aria-label={`工况名 ${raw.label || id}`}
            onCommit={(label) => onPatchScenario(id, {label})}
          />
        </TableCell>

        {/* Mode */}
        <TableCell>
          <WorkflowSelect
            compact
            disabled={readOnly}
            aria-label={`模式 ${raw.label || id}`}
            className="wb-sw-cell-select"
            value={raw.mode || "ground"}
            options={MODE_OPTIONS}
            onChange={(mode) => onPatchScenario(id, {mode})}
          />
        </TableCell>

        {/* Weather / ISA popover */}
        <TableCell>
          <AmbientEditorCell
            scenario={raw}
            resolved={resolved}
            disabled={readOnly}
            open={isAmbientOpen}
            onOpenChange={(nextOpen) => onToggleAmbient(id, nextOpen)}
            onPatch={(patch) => onPatchScenario(id, patch)}
            onError={onError}
          />
        </TableCell>

        {/* Altitude H */}
        <TableCell className="is-num">
          <CommitNumberInput
            value={raw.altitude_m ?? 0}
            disabled={readOnly}
            min={-1000}
            max={25000}
            className="wb-sw-cell-input wb-sw-cell-num"
            aria-label={`高度 ${raw.label || id}`}
            data-field="altitude_m"
            onCommit={(altitudeM) => onPatchScenario(id, {altitude_m: altitudeM})}
            onError={onError}
          />
        </TableCell>

        {/* Speed (Ma or V converted dynamically) */}
        <TableCell className="is-num">
          {isFlight ? (
            <CommitNumberInput
              value={displaySpeed}
              disabled={readOnly}
              min={0}
              digits={unitMeta.digits}
              className="wb-sw-cell-input wb-sw-cell-num"
              aria-label={`速度 ${unitMeta.label} ${raw.label || id}`}
              data-field="speed_value"
              onCommit={(val) => {
                const nextMach = speedToMach(val, speedUnit, ambientC);
                onPatchScenario(id, {
                  mach: nextMach,
                  speed_mode: speedUnit,
                  speed_value: val,
                });
              }}
              onError={onError}
            />
          ) : (
            <span className="wb-sw-muted-dash">—</span>
          )}
        </TableCell>

        {/* Live derived T_env / T_skin / q_s */}
        <TableCell>
          {resolved ? (
            <div className="wb-sw-derived">
              <span className="wb-sw-derived-item">{formatValue(resolved.T_env_c, 1)}°</span>
              <span className="wb-sw-derived-sep">/</span>
              <span className="wb-sw-derived-item" data-tone={skinTone}>
                {formatValue(resolved.T_skin_c, 1)}°
              </span>
              <span className="wb-sw-derived-sep">/</span>
              <span className="wb-sw-derived-item">{Math.round(resolved.q_solar_w_m2)}</span>
              {resolved.warnings.length > 0 && (
                <AppTooltip label={resolved.warnings.join("；")}>
                  <AlertTriangle size={12} className="wb-sw-warn-icon" />
                </AppTooltip>
              )}
            </div>
          ) : (
            <AppTooltip label={resolveError} side="top">
              <Badge variant="destructive" size="sm">计算出错</Badge>
            </AppTooltip>
          )}
        </TableCell>

        {/* Cabin temperature T_c */}
        <TableCell className="is-num">
          <CommitNumberInput
            value={raw.cabin_c ?? 24}
            min={-40}
            max={60}
            disabled={readOnly}
            className="wb-sw-cell-input wb-sw-cell-num wb-sw-cell-num-sm"
            aria-label={`舱温 ${raw.label || id}`}
            data-field="cabin_c"
            onCommit={(cabinC) => onPatchScenario(id, {cabin_c: cabinC})}
            onError={onError}
          />
        </TableCell>

        {/* Total heat load W */}
        <TableCell className="is-num">
          {rowStale ? (
            <Badge
              variant="outline"
              size="sm"
              data-testid="scenario-stale-badge"
              className="wb-sw-load"
              data-tone="pending"
            >
              待重算
            </Badge>
          ) : (
            <span className="wb-sw-load" data-tone={loadTone}>
              {formatSignedLoad(joined.total_w)}
            </span>
          )}
        </TableCell>

        {/* Actions */}
        <TableCell className="is-actions">
          <div className="wb-sw-actions-group">
            <AppTooltip label={isExpanded ? "收起" : "展开详细设置"} side="left">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-expanded={isExpanded}
                aria-label={`详细 ${raw.label || id}`}
                onClick={() => onToggleExpand(id)}
              >
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </Button>
            </AppTooltip>
            <AppTooltip label="设为当前工况" side="left">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-pressed={isActive}
                aria-label={`激活 ${raw.label || id}`}
                onClick={() => onSelectCase?.(id)}
              >
                <Crosshair size={13} />
              </Button>
            </AppTooltip>
            <AppTooltip label="复制工况" side="left">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={readOnly}
                aria-label={`复制 ${raw.label || id}`}
                onClick={() => onDuplicateScenario(raw)}
              >
                <Copy size={12} />
              </Button>
            </AppTooltip>
            <AppTooltip label="删除工况" side="left">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={readOnly || !canDelete}
                aria-label={`删除 ${raw.label || id}`}
                onClick={() => onDeleteScenario(id)}
              >
                <Trash2 size={12} />
              </Button>
            </AppTooltip>
          </div>
        </TableCell>
      </TableRow>

      {/* Modern segmented drawer detail row */}
      {isExpanded && (
        <TableRow className="wb-sw-detail-row" data-detail-for={id}>
          <TableCell colSpan={9}>
            <div className="wb-sw-detail-shell">
              <div className="wb-sw-detail-panel">
                <div className="wb-sw-detail-head">
                  <SegmentedControl
                    aria-label="详细设置分组"
                    size="xs"
                    data-testid="scenario-detail-tabs"
                    value={activeDetailTab}
                    onValueChange={onDetailTabChange}
                    options={detailTabOptions}
                  />
                  {resolved && (
                    <div className="wb-sw-detail-summary">
                      <span>外温 <strong>{formatValue(resolved.T_env_c, 1)} °C</strong></span>
                      <span>蒙皮 <strong data-tone={skinTone}>{formatValue(resolved.T_skin_c, 1)} °C</strong></span>
                      <span>日照 <strong>{Math.round(resolved.q_solar_w_m2)} W/m²</strong></span>
                    </div>
                  )}
                </div>

                {activeDetailTab === "zones" && zones.length > 0 && (
                  <div className="wb-sw-hgrid" data-testid="scenario-detail-zones">
                    {zones.map((zone) => {
                      const override = raw.zone_temperatures?.[zone.id];
                      return (
                        <div key={zone.id} className="wb-sw-hfield">
                          <Label className="wb-sw-hfield-label">
                            <span>{zone.name || zone.label || zone.id}</span>
                          </Label>
                          <div className="wb-sw-hfield-ctrl">
                            <CommitNumberInput
                              allowEmpty
                              min={-40}
                              max={60}
                              value={override ?? ""}
                              placeholder={`默认 ${zone.default_temp_c ?? raw.cabin_c ?? 24}`}
                              disabled={readOnly}
                              className="wb-sw-drawer-input"
                              aria-label={`温区 ${zone.name || zone.id} 温度`}
                              data-field={`zone_temperatures.${zone.id}`}
                              onCommit={(val) => onPatchZoneTemperature(id, zone.id, val)}
                              onError={onError}
                            />
                            <span className="wb-sw-unit-tag">°C</span>
                            {override != null && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={readOnly}
                                aria-label={`清除 ${zone.name || zone.id} 单独设置`}
                                onClick={() => onPatchZoneTemperature(id, zone.id, null)}
                              >
                                <RotateCcw size={11} />
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {activeDetailTab === "advanced" && (
                  <div className="wb-sw-hgrid" data-testid="scenario-detail-advanced">
                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">蒙皮温度算法</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <WorkflowSelect
                          compact
                          disabled={readOnly}
                          aria-label="蒙皮温度算法"
                          className="wb-sw-drawer-select"
                          value={raw.skin_mode ?? (raw.ambient_is_skin ? "ambient" : raw.skin_c != null ? "specified" : "recovery")}
                          options={SKIN_MODE_OPTIONS}
                          onChange={(skinMode) => {
                            if (skinMode === "specified") {
                              onPatchScenario(id, {
                                skin_mode: "specified",
                                skin_c: resolved ? Number(resolved.T_skin_c.toFixed(2)) : (raw.ambient_c ?? 15),
                              });
                            } else {
                              onPatchScenario(id, {
                                skin_mode: skinMode,
                                skin_c: undefined,
                              });
                            }
                          }}
                        />
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">气动恢复系数</Label>
                      <div className="wb-sw-hfield-ctrl">
                        {isFlight ? (
                          <div className="wb-sw-rf-stack">
                            <WorkflowSelect
                              compact
                              disabled={readOnly}
                              aria-label={`气动恢复系数 ${raw.label || id}`}
                              className="wb-sw-drawer-select"
                              value={rfMode}
                              options={RF_MODE_OPTIONS}
                              onChange={(nextMode) => {
                                if (nextMode === "fixed") {
                                  onPatchScenario(id, {
                                    recovery_factor_mode: "fixed",
                                    recovery_factor: raw.recovery_factor ?? DEFAULT_LUMPED_RECOVERY_F,
                                  });
                                } else {
                                  onPatchScenario(id, {recovery_factor_mode: nextMode});
                                }
                              }}
                            />
                            {rfMode === "fixed" ? (
                              <CommitNumberInput
                                value={raw.recovery_factor ?? DEFAULT_LUMPED_RECOVERY_F}
                                min={0}
                                max={2}
                                digits={3}
                                disabled={readOnly}
                                className="wb-sw-drawer-input wb-sw-drawer-input-xs"
                                aria-label={`固定恢复系数 ${raw.label || id}`}
                                data-field="recovery_factor"
                                onCommit={(val) => onPatchScenario(id, {recovery_factor: val})}
                                onError={onError}
                              />
                            ) : (
                              resolved && (
                                <Badge variant="secondary" size="sm">
                                  {resolved.recovery_factor_effective.toFixed(3)}
                                </Badge>
                              )
                            )}
                          </div>
                        ) : (
                          <span className="wb-sw-muted-dash">地面不适用</span>
                        )}
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">冷天不计日照</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <span className="wb-sw-switch-hint">无日照，恢复系数 0.18</span>
                        <Switch
                          checked={Boolean(raw.cold)}
                          disabled={readOnly}
                          aria-label="冷天不计日照"
                          onCheckedChange={(checked) => onPatchScenario(id, {cold: Boolean(checked)})}
                        />
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">手动蒙皮温度</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <FlatNumeric
                          size="xs"
                          unit="°C"
                          data-field="skin_c"
                          disabled={readOnly || (raw.skin_mode !== "specified" && raw.skin_c == null)}
                          value={raw.skin_c ?? (resolved ? Number(resolved.T_skin_c.toFixed(2)) : "")}
                          aria-label="手动蒙皮温度"
                          onChange={(val) => {
                            if (val === "") return;
                            const num = Number(val);
                            if (Number.isFinite(num)) onPatchScenario(id, {skin_mode: "specified", skin_c: num});
                          }}
                        />
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">手动日照强度</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <CommitNumberInput
                          allowEmpty
                          min={0}
                          value={raw.solar_irradiance_w_m2 ?? ""}
                          placeholder={resolved ? `自动 ${Math.round(resolved.q_solar_w_m2)}` : "自动"}
                          disabled={readOnly}
                          className="wb-sw-drawer-input"
                          aria-label="手动日照强度"
                          data-field="solar_irradiance_w_m2"
                          onCommit={(val) => onPatchScenario(id, {solar_irradiance_w_m2: val === null ? undefined : val})}
                          onError={onError}
                        />
                        <span className="wb-sw-unit-tag">W/m²</span>
                        {raw.solar_irradiance_w_m2 != null && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={readOnly}
                            aria-label="恢复自动日照强度"
                            onClick={() => onPatchScenario(id, {solar_irradiance_w_m2: undefined})}
                          >
                            <RotateCcw size={11} />
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">地面风速</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <CommitNumberInput
                          allowEmpty
                          min={0}
                          value={raw.ground_wind_speed_m_s ?? ""}
                          placeholder="默认 1.5"
                          disabled={readOnly}
                          className="wb-sw-drawer-input"
                          aria-label="地面风速"
                          data-field="ground_wind_speed_m_s"
                          onCommit={(val) => onPatchScenario(id, {ground_wind_speed_m_s: val === null ? undefined : val})}
                          onError={onError}
                        />
                        <span className="wb-sw-unit-tag">m/s</span>
                      </div>
                    </div>

                    <div className="wb-sw-hfield">
                      <Label className="wb-sw-hfield-label">舱内气压</Label>
                      <div className="wb-sw-hfield-ctrl">
                        <CommitNumberInput
                          allowEmpty
                          min={0}
                          value={raw.cabin_pressure_pa ?? ""}
                          placeholder="默认 101325"
                          disabled={readOnly}
                          className="wb-sw-drawer-input"
                          aria-label="舱内气压"
                          data-field="cabin_pressure_pa"
                          onCommit={(val) => onPatchScenario(id, {cabin_pressure_pa: val === null ? undefined : val})}
                          onError={onError}
                        />
                        <span className="wb-sw-unit-tag">Pa</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeDetailTab === "telemetry" && resolved && (
                  <div className="wb-sw-provenance" data-testid="scenario-detail-telemetry">
                    <span>声速 <strong>{resolved.speed_of_sound_m_s.toFixed(2)} m/s</strong></span>
                    <span>大气压 <strong>{Math.round(resolved.p_h_pa)} Pa</strong></span>
                    <span>马赫数 <strong>{resolved.mach.toFixed(4)}</strong></span>
                    <span>恢复系数 <strong>{resolved.recovery_factor_effective.toFixed(4)}</strong></span>
                    <span>等效恢复系数 <strong>{resolved.r_equiv.toFixed(4)}</strong></span>
                    <span>恢复系数算法 <strong>{RF_SOURCE_LABELS[resolved.recovery_factor_source] ?? resolved.recovery_factor_source}</strong></span>
                    <span>蒙皮温度算法 <strong>{SKIN_SOURCE_LABELS[resolved.skin_source] ?? resolved.skin_source}</strong></span>
                    <span>日照算法 <strong>{SOLAR_SOURCE_LABELS[resolved.solar_source] ?? resolved.solar_source}</strong></span>
                  </div>
                )}

                {resolved?.warnings?.length > 0 && (
                  <div className="wb-sw-warning-list">
                    {resolved.warnings.map((msg, idx) => (
                      <span key={idx}>{msg}</span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  );
});

/**
 * Right-pane standalone ScenarioWorkbench for Bauhaus Workbench vNext.
 * Provides real-time H / V(Ma) / f -> T_skin physics resolution, single-table inline
 * editing, expandable per-scenario override & multi-zone cabin temperature panels,
 * bidirectional hover/active synchronization, CSV I/O, and the handoff batch generator.
 *
 * Strictly commits edits via `onCommitScenarios` and never mutates `project.model`.
 *
 * @param {{
 *   project?: Record<string, any>,
 *   scenarioSet?: Record<string, any>,
 *   cases?: Array<Record<string, any>> | null,
 *   result?: Record<string, any>,
 *   stale?: boolean,
 *   focusDiagnostic?: { path?: string, message?: string, nonce?: number | string } | null,
 *   activeCaseId?: string | null,
 *   hoverCaseId?: string | null,
 *   busy?: boolean,
 *   wide?: boolean,
 *   onToggleWide?: () => void,
 *   onSelectPack?: (packId: string) => void,
 *   onCommitScenarios?: (nextScenarios: Array<Record<string, any>>) => void,
 *   onCreatePack?: (payload: { name: string, scenarios: Array<Record<string, any>> }) => void,
 *   onSelectCase?: (id: string) => void,
 *   onHoverCase?: (id: string | null) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function ScenarioWorkbench({
  project,
  scenarioSet,
  cases = null,
  result,
  stale = false,
  focusDiagnostic = null,
  activeCaseId = null,
  hoverCaseId = null,
  busy = false,
  wide = false,
  onToggleWide,
  onSelectPack,
  onCommitScenarios,
  onCreatePack,
  onSelectCase,
  onHoverCase,
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [scope, setScope] = useState("all");
  const [speedUnit, setSpeedUnit] = useState("mach");
  const [expandedId, setExpandedId] = useState(null);
  const expandedIdRef = useRef(expandedId);
  expandedIdRef.current = expandedId;
  const [detailTab, setDetailTab] = useState("advanced");
  const [pendingFocusField, setPendingFocusField] = useState(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef(null);
  const scrollRef = useRef(null);

  const scenarios = Array.isArray(scenarioSet?.scenarios) ? scenarioSet.scenarios : [];
  const scenariosRef = useRef(scenarios);
  scenariosRef.current = scenarios;
  const libraries = Array.isArray(project?.scenario_sets) ? project.scenario_sets : [];
  const zones = useMemo(
    () => (Array.isArray(project?.model?.zones) ? project.model.zones : []),
    [project?.model?.zones],
  );
  const readOnly = busy || !onCommitScenarios;

  const sameSet = !scenarioSet?.id || !result?.scenario_set_id || scenarioSet.id === result.scenario_set_id;
  const joinedRows = useMemo(() => {
    if (Array.isArray(cases)) {
      const byId = new Map(cases.map((row) => [row.scenario_id ?? row.id, row]));
      return scenarios.map((raw) => {
        const matched = byId.get(raw.id);
        if (matched) {
          return {
            ...matched,
            ...raw,
            scenario_id: raw.id,
            pending: Boolean(stale || matched.pending),
          };
        }
        return {...raw, scenario_id: raw.id, pending: true};
      });
    }
    const rows = joinScenarios(scenarios, sameSet ? result?.cases ?? [] : []);
    return stale ? rows.map((row) => ({...row, pending: true})) : rows;
  }, [cases, scenarios, result, sameSet, stale]);
  const rawById = useMemo(
    () => new Map(scenarios.map((row) => [row.id, row])),
    [scenarios],
  );
  const winners = useMemo(
    () => (stale ? {ground_hot: null, air_hot: null, cold_extreme: null} : envelopeExtremes(joinedRows.filter((row) => !row.pending))),
    [joinedRows, stale],
  );
  const extremeIds = useMemo(
    () => new Set(Object.values(winners).map((item) => item?.scenario_id).filter(Boolean)),
    [winners],
  );

  // Resolve real-time operating points for every scenario row (WeakMap-cached by immutable raw row reference).
  const enrichedRows = useMemo(
    () => joinedRows.map((row) => {
      const raw = rawById.get(row.scenario_id) ?? row;
      const {resolved, resolveError} = resolveOperatingPointCached(raw);
      return {joined: row, raw, resolved, resolveError};
    }),
    [joinedRows, rawById],
  );

  // Filter counts for scope segmented control.
  const counts = useMemo(() => {
    let flight = 0;
    let ground = 0;
    let extreme = 0;
    let pending = 0;
    for (const item of enrichedRows) {
      if (item.raw.mode === "flight") flight += 1;
      else ground += 1;
      if (extremeIds.has(item.raw.id)) extreme += 1;
      if (stale || item.joined.pending || !Number.isFinite(item.joined.total_w)) pending += 1;
    }
    return {all: enrichedRows.length, flight, ground, extreme, pending};
  }, [enrichedRows, extremeIds, stale]);

  const filteredRows = useMemo(() => {
    const term = deferredQuery.trim().toLowerCase();
    return enrichedRows.filter(({raw, joined}) => {
      if (scope === "flight" && raw.mode !== "flight") return false;
      if (scope === "ground" && raw.mode !== "ground") return false;
      if (scope === "extreme" && !extremeIds.has(raw.id)) return false;
      if (scope === "pending" && !(stale || joined.pending || !Number.isFinite(joined.total_w))) return false;
      if (!term) return true;
      return [raw.label, raw.weather, raw.altitude_m, raw.id]
        .join(" ")
        .toLowerCase()
        .includes(term);
    });
  }, [enrichedRows, deferredQuery, scope, extremeIds, stale]);

  // Smoothly scroll the active row into view when activeCaseId changes externally.
  useEffect(() => {
    if (!activeCaseId || !scrollRef.current) return;
    const rows = scrollRef.current.querySelectorAll("tr[data-scenario-id]");
    for (const node of rows) {
      if (node.dataset.scenarioId === activeCaseId) {
        node.scrollIntoView?.({block: "nearest", behavior: "smooth"});
        break;
      }
    }
  }, [activeCaseId]);

  const [openAmbientRowId, setOpenAmbientRowId] = useState(null);
  const prevPackIdRef = useRef(scenarioSet?.id);

  // Reset row-scoped drawer tab and ambient popover whenever the active scenario pack switches.
  useEffect(() => {
    if (prevPackIdRef.current !== scenarioSet?.id) {
      prevPackIdRef.current = scenarioSet?.id;
      setExpandedId(null);
      setDetailTab("advanced");
      setOpenAmbientRowId(null);
    }
  }, [scenarioSet?.id]);

  // Expand, auto-open ambient popover when needed, and scroll/focus the offending scenario field.
  useEffect(() => {
    const rawPath = String(focusDiagnostic?.path ?? "").trim();
    if (!rawPath) return;
    const normPath = rawPath.replace(/\[(\d+)\]/g, ".$1");
    const match = /^scenario_sets\.(\d+)\.scenarios\.(\d+)(?:\.([A-Za-z0-9_.\-:]+))?/.exec(normPath);
    if (!match) return;
    const setIdx = Number(match[1]);
    const caseIdx = Number(match[2]);
    const rawField = match[3] || null;
    const targetPack = project?.scenario_sets?.[setIdx];
    if (targetPack?.id && scenarioSet?.id && targetPack.id !== scenarioSet.id) return;
    const targetScenario = scenarios[caseIdx];
    if (!targetScenario) return;
    const nextDrawer = resolveDiagnosticDrawerState(rawField, targetScenario.id);
    setScope("all");
    setQuery("");
    setExpandedId(nextDrawer.expandedId);
    setDetailTab(nextDrawer.detailTab);
    setOpenAmbientRowId(nextDrawer.openAmbientRowId);
    setPendingFocusField({id: targetScenario.id, field: nextDrawer.field});
    onSelectCase?.(targetScenario.id);
  }, [focusDiagnostic, project, scenarioSet, scenarios, onSelectCase]);

  useEffect(() => {
    if (!pendingFocusField || !scrollRef.current) return;
    const {id, field} = pendingFocusField;
    if (expandedId !== id) return;
    const rowEl = scrollRef.current.querySelector(`tr[data-scenario-id="${id}"]`);
    rowEl?.scrollIntoView?.({block: "center", behavior: "smooth"});
    const focusTarget = () => {
      if (!field) return false;
      const escapedField = field.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const selector = `[data-field="${escapedField}"]`;
      const detailEl = scrollRef.current?.querySelector(`tr[data-detail-for="${id}"]`);
      const popoverEl = typeof document !== "undefined"
        ? document.querySelector(`[data-ambient-popover-for="${id}"]`)
        : null;
      const fieldEl = rowEl?.querySelector(selector)
        ?? detailEl?.querySelector(selector)
        ?? popoverEl?.querySelector(selector);
      if (fieldEl?.focus) {
        fieldEl.focus();
        return true;
      }
      return false;
    };
    if (!focusTarget() && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => { focusTarget(); });
    }
    setPendingFocusField(null);
  }, [pendingFocusField, expandedId, detailTab, openAmbientRowId]);

  const warningTotal = useMemo(
    () => enrichedRows.reduce((sum, item) => sum + (item.resolved?.warnings?.length ?? 0), 0),
    [enrichedRows],
  );

  const commit = useCallback((nextList) => {
    if (readOnly) return;
    setError("");
    onCommitScenarios(nextList);
  }, [readOnly, onCommitScenarios]);

  const patchScenario = useCallback((id, patch) => {
    const next = scenariosRef.current.map((row) => (
      row.id === id ? applyScenarioRowPatch(row, patch) : row
    ));
    commit(next);
  }, [commit]);

  const patchZoneTemperature = useCallback((id, zoneId, tempC) => {
    const next = scenariosRef.current.map((row) => {
      if (row.id !== id) return row;
      const currentMap = row.zone_temperatures && typeof row.zone_temperatures === "object"
        ? {...row.zone_temperatures}
        : {};
      if (tempC === null || tempC === undefined) {
        delete currentMap[zoneId];
      } else {
        currentMap[zoneId] = tempC;
      }
      const updated = {...row, zone_temperatures: currentMap};
      if (!Object.keys(currentMap).length) {
        delete updated.zone_temperatures;
      }
      return updated;
    });
    commit(next);
  }, [commit]);

  function addScenario() {
    const currentList = scenariosRef.current;
    const template = currentList[currentList.length - 1];
    const id = nextScenarioId();
    const newRow = {
      id,
      label: `自定义工况 ${currentList.length + 1}`,
      weather: "ISA",
      mode: "flight",
      altitude_m: 8000,
      ambient_mode: "isa_offset",
      isa_delta_c: 0,
      ambient_c: -37,
      cabin_c: Number.isFinite(template?.cabin_c) ? template.cabin_c : 24,
      mach: 0.79,
      cold: false,
      recovery_factor_mode: "fixed",
      recovery_factor: DEFAULT_LUMPED_RECOVERY_F,
    };
    setScope("all");
    setQuery("");
    setExpandedId(id);
    setDetailTab("advanced");
    setOpenAmbientRowId(null);
    commit([...currentList, newRow]);
    onSelectCase?.(id);
  }

  const duplicateScenario = useCallback((raw) => {
    const currentList = scenariosRef.current;
    const id = nextScenarioId();
    const copy = {
      ...raw,
      id,
      label: `${raw.label || raw.id} (副本)`,
      zone_temperatures: raw.zone_temperatures ? {...raw.zone_temperatures} : undefined,
    };
    if (copy.zone_temperatures === undefined) delete copy.zone_temperatures;
    const index = currentList.findIndex((row) => row.id === raw.id);
    const next = [...currentList];
    next.splice(index >= 0 ? index + 1 : next.length, 0, copy);
    setExpandedId(id);
    setDetailTab("advanced");
    setOpenAmbientRowId(null);
    commit(next);
    onSelectCase?.(id);
  }, [commit, onSelectCase]);

  const deleteScenario = useCallback((id) => {
    const currentList = scenariosRef.current;
    if (currentList.length <= 1) {
      setError("工况包至少需要保留一条工况");
      return;
    }
    if (expandedIdRef.current === id) {
      setExpandedId(null);
      setDetailTab("advanced");
    }
    setOpenAmbientRowId((prev) => (prev === id ? null : prev));
    commit(currentList.filter((row) => row.id !== id));
  }, [commit]);

  const handleSelectPack = useCallback((packId) => {
    setExpandedId(null);
    setDetailTab("advanced");
    setOpenAmbientRowId(null);
    onSelectPack?.(packId);
  }, [onSelectPack]);

  const handleToggleExpand = useCallback((id) => {
    setExpandedId((prev) => (prev === id ? null : id));
    setDetailTab("advanced");
    setOpenAmbientRowId(null);
  }, []);

  const handleToggleAmbient = useCallback((id, nextOpen) => {
    setOpenAmbientRowId((prev) => (nextOpen ? id : (prev === id ? null : prev)));
  }, []);

  async function handleImportCsv(file) {
    if (!file) return;
    try {
      const parsed = parseScenarioCsv(await file.text());
      setScope("all");
      setQuery("");
      setExpandedId(null);
      setDetailTab("advanced");
      setOpenAmbientRowId(null);
      commit(parsed);
    } catch (cause) {
      setError(`导入 CSV 失败，已保留原工况：${cause?.message || String(cause)}`);
    }
  }

  function handleBatchApply({scenarios: nextScenarios, generatedOnly, mergeMode, packName}) {
    setScope("all");
    setQuery("");
    setExpandedId(null);
    setDetailTab("advanced");
    setOpenAmbientRowId(null);
    if (mergeMode === "new_pack" && onCreatePack) {
      onCreatePack({name: packName, scenarios: generatedOnly});
      return;
    }
    commit(nextScenarios);
  }

  const scopeOptions = SCOPE_OPTIONS.map((opt) => ({
    value: opt.value,
    label: (
      <>
        <span>{opt.label}</span>
        <span className="wb-sw-scope-count">{counts[opt.value] ?? 0}</span>
      </>
    ),
  }));

  const unitMeta = SPEED_UNIT_META[speedUnit];
  const scenarioCols = useResizableColumns({
    storageKey: "wb:col-widths:scenario-table:v1",
    columns: SCENARIO_TABLE_COLUMNS,
  });

  return (
    <section
      className="wb-sw-root"
      data-testid="scenario-workbench"
      data-wide={wide ? "true" : "false"}
      aria-label="工况输入台"
    >
      {/* Top toolbar */}
      <header className="wb-sw-toolbar">
        {libraries.length >= 2 && onSelectPack ? (
          <ScenarioPackPicker
            libraries={libraries}
            scenarioSetId={scenarioSet?.id}
            onSwitch={handleSelectPack}
            busy={busy}
          />
        ) : (
          <AppTooltip label={scenarioSet?.name || "当前工况包"} side="bottom">
            <div className="wb-sw-pack-pill">
              <Package size={12} />
              <span className="wb-sw-pack-pill-name">{scenarioSet?.name || "默认工况包"}</span>
              <Badge variant="secondary" size="sm">{scenarios.length}</Badge>
            </div>
          </AppTooltip>
        )}

        <Button type="button" variant="secondary" size="xs" disabled={readOnly} onClick={addScenario}>
          <Plus size={12} />
          <span>新增工况</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={readOnly}
          data-testid="open-batch-generator"
          onClick={() => setBatchOpen(true)}
        >
          <Layers size={12} />
          <span>批量生成</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={readOnly}
          onClick={() => fileRef.current?.click()}
        >
          <Upload size={12} />
          <span>导入 CSV</span>
        </Button>
        <Input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          aria-label="工况 CSV 文件"
          className="wb-sw-file-hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            handleImportCsv(file);
          }}
        />

        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!scenarios.length}
          onClick={() => downloadScenariosCsv(scenarios)}
        >
          <Download size={12} />
          <span>导出 CSV</span>
        </Button>

        <span className="wb-sw-spacer" />

        {onToggleWide && (
          <AppTooltip label={wide ? "还原工作区视图" : "展开全宽视图"} side="left">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-pressed={wide}
              aria-label={wide ? "还原视图" : "展开全宽"}
              onClick={onToggleWide}
            >
              {wide ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              <span>{wide ? "还原视图" : "展开全宽"}</span>
            </Button>
          </AppTooltip>
        )}
      </header>

      {/* Search + scope + global speed unit row */}
      <div className="wb-sw-filters">
        <div className="wb-sw-search-wrap">
          <Search size={12} className="wb-sw-search-icon" />
          <Input
            type="search"
            size="sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选工况、天气或高度"
            aria-label="筛选工况"
            className="wb-sw-search-input"
          />
        </div>

        <div className="wb-sw-seg-wrap">
          <SegmentedControl
            aria-label="工况模式筛选"
            size="xs"
            value={scope}
            onValueChange={setScope}
            options={scopeOptions}
          />
          <SegmentedControl
            aria-label="全局速度单位"
            size="xs"
            value={speedUnit}
            onValueChange={setSpeedUnit}
            options={SPEED_UNIT_OPTIONS}
          />
        </div>
      </div>

      {/* Inline error banner */}
      {error && (
        <div role="alert" className="wb-sw-alert">
          <span>{error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => setError("")}>
            关闭
          </Button>
        </div>
      )}

      {/* Main inline-editable scenario table */}
      <div className="wb-sw-table-wrap" ref={scrollRef}>
        <Table className="wb-sw-table wb-resizable-table">
          {scenarioCols.renderColGroup()}
          <TableHeader>
            <TableRow>
              <TableHead className="wb-sw-col-name">
                工况名称
                {scenarioCols.renderResizeHandle("label", "工况名称")}
              </TableHead>
              <TableHead className="wb-sw-col-mode">
                模式
                {scenarioCols.renderResizeHandle("mode", "模式")}
              </TableHead>
              <TableHead className="wb-sw-col-ambient">
                外界天气
                {scenarioCols.renderResizeHandle("ambient", "外界天气")}
              </TableHead>
              <TableHead className="is-num wb-sw-col-alt">
                高度<span className="wb-th-unit">m</span>
                {scenarioCols.renderResizeHandle("altitude", "高度")}
              </TableHead>
              <TableHead className="is-num">
                速度<span className="wb-th-unit">{unitMeta.label}</span>
                {scenarioCols.renderResizeHandle("speed", "速度")}
              </TableHead>
              <TableHead>
                外温 / 蒙皮 / 日照
                {scenarioCols.renderResizeHandle("derived", "外温 / 蒙皮 / 日照")}
              </TableHead>
              <TableHead className="is-num">
                舱温<span className="wb-th-unit">°C</span>
                {scenarioCols.renderResizeHandle("cabin", "舱温")}
              </TableHead>
              <TableHead className="is-num">
                总热负荷<span className="wb-th-unit">W</span>
                {scenarioCols.renderResizeHandle("load", "总热负荷")}
              </TableHead>
              <TableHead className="is-actions">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredRows.map(({raw, joined, resolved, resolveError}) => (
              <ScenarioRow
                key={raw.id}
                raw={raw}
                joined={joined}
                resolved={resolved}
                resolveError={resolveError}
                zones={zones}
                readOnly={readOnly}
                stale={stale}
                speedUnit={speedUnit}
                unitMeta={unitMeta}
                canDelete={scenarios.length > 1}
                isExpanded={expandedId === raw.id}
                detailTab={detailTab}
                onDetailTabChange={setDetailTab}
                isActive={raw.id === activeCaseId}
                isHovered={raw.id === hoverCaseId}
                isAmbientOpen={openAmbientRowId === raw.id}
                onToggleExpand={handleToggleExpand}
                onToggleAmbient={handleToggleAmbient}
                onPatchScenario={patchScenario}
                onPatchZoneTemperature={patchZoneTemperature}
                onDuplicateScenario={duplicateScenario}
                onDeleteScenario={deleteScenario}
                onSelectCase={onSelectCase}
                onHoverCase={onHoverCase}
                onError={setError}
              />
            ))}
          </TableBody>
        </Table>

        {!filteredRows.length && (
          <div className="wb-sw-empty">没有匹配的工况，请调整筛选条件或点击「新增工况」。</div>
        )}
      </div>

      {/* Footer status bar */}
      <footer className="wb-sw-footer" role="status">
        <span>
          显示 <strong>{filteredRows.length}</strong> 项（共 <strong>{scenarios.length}</strong> 项）
        </span>
        <span>
          {warningTotal > 0 ? `${warningTotal} 条边界告警` : "全部工况参数正常"}
        </span>
      </footer>

      <HandoffBatchGeneratorDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        existingScenarios={scenarios}
        canCreatePack={Boolean(onCreatePack)}
        onApply={handleBatchApply}
      />
    </section>
  );
}
