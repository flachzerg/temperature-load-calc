import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import {Switch} from "@/components/ui/switch";
import {SegmentedControl} from "@/design-system/index.js";
import {FieldControl, Hint} from "../../workbench/forms/SchemaForm";
import {LockKeyhole, Star} from "lucide-react";
/** High-density single-interface strategy editor reused by Inspector and Canvas Quick Editor. */
import React, {useMemo, useState} from "react";
import {BookOpen, Check, GitCompare, Info, RotateCcw} from "lucide-react";
import {WorkflowSelect} from "../Select";
import {
  cleanStrategyText, effectiveStrategyId, isNonDefaultStrategy, sharedOwnersForSlot,
  shortStrategyTitle, strategyControlMode,
} from "./strategyModel";
import {alignComparisonForChoice, requiredFieldSpecsForDraft, toggleSlotComparison} from "./strategyTransaction";

/** Parse an HTML number input while preserving empty strings for native feedback. @param {HTMLInputElement} input */
function parseNumericInput(input) {
  return input.value === "" ? "" : input.valueAsNumber;
}

/** Render inline companion parameter fields directly under their owning strategy. @param {object} props */
function FieldGrid({project, specs, values, errors, disabled, onChange, prefix = ""}) {
  if (!specs.length) return null;
  const twoCol = specs.length >= 2;
  return <div className={`strat-fields ${twoCol ? "is-two-col" : ""}`}>
    {specs.map(spec => {
      const value = values[spec.fieldKey] ?? spec.defaultValue ?? "";
      const err = errors?.[spec.fieldKey];
      return <Label key={prefix + spec.fieldKey} className={`strat-field ${err ? "is-invalid" : ""}`}>
        <span className="strat-field-label">{spec.label}</span>
        <div className="strat-field-box">
          {["number", "integer", undefined].includes(spec.type) ? <Input
            type="number"
            name={spec.fieldKey}
            data-strategy-field={spec.name}
            value={value}
            min={spec.min}
            max={spec.max}
            step={spec.type === "integer" ? 1 : "any"}
            required={spec.required !== false}
            placeholder={spec.placeholder || ""}
            disabled={disabled}
            aria-invalid={Boolean(err)}
            onChange={event => onChange(spec.fieldKey, parseNumericInput(event.target))}
          /> : <FieldControl field={spec} project={project} value={value} disabled={disabled} onChange={next => onChange(spec.fieldKey, next)}/>}
          {spec.unit && <span className="strat-field-unit">{spec.unit}</span>}
        </div>
        {err && <small className="strat-field-error" role="alert">{err}</small>}
      </Label>;
    })}
  </div>;
}

/** Render progressive inline method / applicability / source documentation. @param {object} props */
export function StrategyInfoCard({spec}) {
  if (!spec) return null;
  return <article className="strategy-spec-card strat-info-card" data-testid="strategy-spec-card">
    <header>
      <strong>{cleanStrategyText(spec.title)}</strong>
      {spec.badge && spec.badge !== "builtin" && <span className="strat-info-badge">{cleanStrategyText(spec.badge)}</span>}
    </header>
    {spec.description && <div className="strategy-spec-block">
      <h4>物理方法</h4>
      <p>{cleanStrategyText(spec.description)}</p>
    </div>}
    {spec.applicability && <div className="strategy-spec-block">
      <h4>适用条件</h4>
      <p>{cleanStrategyText(spec.applicability)}</p>
    </div>}
    {spec.source && <footer><BookOpen size={13}/><span>{cleanStrategyText(spec.source)}</span></footer>}
  </article>;
}

/** Single strategy interface section: adaptive selector, inline parameters, A/B toggle, and progressive info. @param {object} props */
export function StrategySection({
  slot,
  project,
  draft,
  selectedId,
  originalStrategies,
  fieldValues = {},
  fieldErrors = {},
  compare,
  disabled = false,
  focused = false,
  compact = false,
  showCompare = true,
  defaultInfoOpen = false,
  onSelectStrategy,
  onChangeField,
  onChangeCompare,
  sectionRef,
}) {
  const [hoveredId, setHoveredId] = useState(null);
  const [infoOpen, setInfoOpen] = useState(defaultInfoOpen);
  const strategies = slot?.strategies || [];
  const mode = strategyControlMode(strategies);
  const activeId = selectedId || effectiveStrategyId(slot, draft?.strategies);
  const nonDefault = isNonDefaultStrategy(slot, {[slot.interface_id]: activeId});
  const activeSpec = strategies.find(item => item.id === (hoveredId || activeId)) || strategies[0];
  const selectedSpec = strategies.find(item => item.id === activeId) || strategies[0];
  const compareEnabled = compare?.interface_id === slot.interface_id;
  const others = useMemo(() => strategies.filter(item => item.id !== activeId), [strategies, activeId]);
  const sharedOwners = useMemo(() => sharedOwnersForSlot(slot, draft), [slot, draft]);
  const primarySpecs = useMemo(() => requiredFieldSpecsForDraft(slot, activeId, null), [slot, activeId]);
  const compareBSpecs = useMemo(() => compareEnabled
    ? requiredFieldSpecsForDraft(slot, activeId, compare).slice(primarySpecs.length) : [],
  [compareEnabled, compare, slot, activeId, primarySpecs]);

  /** Choose a strategy and align A/B when comparing this slot. @param {string} nextId */
  function choose(nextId) {
    if (disabled || nextId === activeId) return;
    const nextCompare = alignComparisonForChoice(slot, nextId, activeId, compare);
    onSelectStrategy(nextId, nextCompare);
  }

  /** Restore this interface to its registered default strategy. */
  function restoreDefault() {
    if (disabled || !slot.default_strategy_id || activeId === slot.default_strategy_id) return;
    choose(slot.default_strategy_id);
  }

  return <section
    ref={sectionRef}
    className={`strat-section ${compact ? "is-compact" : ""} ${focused ? "is-focused-slot" : ""} ${mode === "fixed" ? "is-fixed" : ""}`}
    data-strategy-section={slot.interface_id}
    data-non-default={nonDefault ? "true" : "false"}
  >
    <header className="strat-sec-head">
      <div className="strat-sec-title">
        <h4>{cleanStrategyText(slot.label)}</h4>
      </div>
      <div className="strat-sec-actions">
        {nonDefault && !disabled && <Hint text="恢复默认策略" side="top">
          <Button variant="ghost" size="sm" type="button" className="strat-icon-btn strat-reset-btn"
            data-strategy-reset={slot.interface_id} aria-label="恢复默认策略"
            onClick={restoreDefault}><RotateCcw size={12}/></Button>
        </Hint>}
        {showCompare && others.length > 0 && <Hint text="A/B 策略对比">
          <Label className="wb-compare"><GitCompare size={14}/>
            <Switch aria-label="A/B 策略对比" checked={compareEnabled} data-strategy-ab-toggle={slot.interface_id}
              disabled={disabled} onCheckedChange={() => onChangeCompare?.(toggleSlotComparison(slot, activeId, compare, originalStrategies))}/>
          </Label>
        </Hint>}
        <Hint text={infoOpen ? "收起方法说明" : "查看物理方法、适用条件与参考来源"} side="top">
          <Button variant="ghost" size="sm" type="button" className={`strat-icon-btn ${infoOpen ? "is-active" : ""}`}
            data-strategy-info-toggle={slot.interface_id}
            aria-expanded={infoOpen}
            aria-label={`${infoOpen ? "收起" : "查看"}${cleanStrategyText(slot.label)}方法说明`}
            onClick={() => setInfoOpen(open => !open)}>
            <Info size={13}/>
          </Button>
        </Hint>
      </div>
    </header>

    {mode === "empty" && <p className="wf-error">当前暂无可选计算方法。</p>}

    {mode === "fixed" && selectedSpec && <div className="strat-fixed-row" data-strategy-id={selectedSpec.id}>
      <Hint text="不可切换"><LockKeyhole size={13}/></Hint><span className="strat-fixed-name">{cleanStrategyText(selectedSpec.title)}</span>
    </div>}

    {mode === "segmented" && <SegmentedControl
      size="sm"
      value={activeId}
      onValueChange={choose}
      className="strat-control is-segmented"
      role="radiogroup"
      aria-label={cleanStrategyText(slot.label)}
      options={strategies.map(option => {
        const isSelected = option.id === activeId;
        const isDefault = option.id === slot.default_strategy_id;
        return {
          value: option.id,
          disabled,
          className: `strat-seg-btn ${isSelected ? "is-selected" : ""}`,
          icon: isSelected ? <Check size={12} strokeWidth={2.8} className="strat-seg-check"/> : null,
          label: <>
            <span className="strat-seg-label">{shortStrategyTitle(option, slot)}</span>
            {isDefault && <Hint text="默认"><Star size={11} aria-label="默认"/></Hint>}
          </>,
          itemProps: {
            role: "radio",
            "aria-checked": isSelected,
            "data-strategy-id": option.id,
            onMouseEnter: () => setHoveredId(option.id),
            onMouseLeave: () => setHoveredId(null),
            onFocus: () => setHoveredId(option.id),
            onBlur: () => setHoveredId(null),
          },
        };
      })}
    />}

    {mode === "grid" && <ToggleGroup type="single" value={activeId} onValueChange={id => { if (id) choose(id); }}
      className="strat-control is-grid"
      role="radiogroup"
      aria-label={cleanStrategyText(slot.label)}
    >
      {strategies.map(option => {
        const isSelected = option.id === activeId;
        const isDefault = option.id === slot.default_strategy_id;
        return <ToggleGroupItem value={option.id}
          size="sm"
          key={option.id}
          type="button"
          role="radio"
          aria-checked={isSelected}
          data-strategy-id={option.id}
          disabled={disabled}
          className={`strat-seg-btn ${isSelected ? "is-selected" : ""}`}
          onMouseEnter={() => setHoveredId(option.id)}
          onMouseLeave={() => setHoveredId(null)}
          onFocus={() => setHoveredId(option.id)}
          onBlur={() => setHoveredId(null)}
        >
          {isSelected && <Check size={12} strokeWidth={2.8} className="strat-seg-check"/>}
          <span className="strat-seg-label">{shortStrategyTitle(option, slot)}</span>
          {isDefault && <Hint text="默认"><Star size={11} aria-label="默认"/></Hint>}
        </ToggleGroupItem>;
      })}
    </ToggleGroup>}

    {mode === "select" && <div className="strat-select-wrap">
      <WorkflowSelect
        aria-label={cleanStrategyText(slot.label)}
        compact={compact}
        disabled={disabled}
        value={activeId}
        options={strategies.map(option => ({
          value: option.id,
          label: cleanStrategyText(option.title),
        }))}
        onChange={choose}
      />
    </div>}

    {!infoOpen && activeSpec?.description && <Hint text={cleanStrategyText(activeSpec.description)} side="top">
      <p className="strat-summary-line">
        {hoveredId && hoveredId !== activeId ? `${shortStrategyTitle(activeSpec, slot)}：${cleanStrategyText(activeSpec.description)}` : cleanStrategyText(activeSpec.description)}
      </p>
    </Hint>}

    <FieldGrid project={project} specs={primarySpecs} values={fieldValues} errors={fieldErrors} disabled={disabled} onChange={onChangeField}/>

    {compareEnabled && others.length > 0 && <div className="strat-ab-panel" data-testid={`strategy-ab-panel-${slot.interface_id}`}>
      <div className="strat-ab-row">
        <span className="strat-ab-label"><b>B</b> 对比方法</span>
        <WorkflowSelect
          aria-label="对比策略 B"
          compact
          disabled={disabled}
          value={compare.strategy_b}
          options={others.map(item => ({value: item.id, label: shortStrategyTitle(item, slot)}))}
          onChange={val => onChangeCompare?.({...compare, strategy_a: activeId, strategy_b: val})}
        />
      </div>
      {compareBSpecs.length > 0 && <div className="strat-ab-fields">
        <span className="strat-ab-fields-note">对比方法 B 所需参数</span>
        <FieldGrid project={project} specs={compareBSpecs} values={fieldValues} errors={fieldErrors} disabled={disabled}
          onChange={onChangeField} prefix="b:"/>
      </div>}
      {fieldErrors?._compare && <small className="strat-field-error" role="alert">{fieldErrors._compare}</small>}
    </div>}

    {infoOpen && <StrategyInfoCard spec={activeSpec}/>}

    {!compact && sharedOwners.length > 1 && <p className="strat-shared-note">
      与 {sharedOwners.map(owner => owner.title).join("、")} 共享此策略
    </p>}
  </section>;
}
