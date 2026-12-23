/** High-density single-interface strategy editor reused by Inspector and Canvas Quick Editor. */
import React, {useMemo, useState} from "react";
import {BookOpen, Check, GitCompare, Info, RotateCcw} from "lucide-react";
import {WorkflowSelect} from "../Select";
import {
  cleanStrategyText, effectiveStrategyId, isNonDefaultStrategy, sharedOwnersForSlot,
  shortStrategyTitle, strategyControlMode, strategyFieldSpecs,
} from "./strategyModel";
import {alignComparisonForChoice, toggleSlotComparison} from "./strategyTransaction";

/** Parse an HTML number input while preserving empty strings for native feedback. @param {HTMLInputElement} input */
function parseNumericInput(input) {
  return input.value === "" ? "" : input.valueAsNumber;
}

/** Render inline companion parameter fields directly under their owning strategy. @param {object} props */
function FieldGrid({specs, values, errors, disabled, onChange, prefix = ""}) {
  if (!specs.length) return null;
  const twoCol = specs.length >= 2;
  return <div className={`strat-fields ${twoCol ? "is-two-col" : ""}`}>
    {specs.map(spec => {
      const value = values[spec.name] ?? spec.defaultValue ?? "";
      const err = errors?.[spec.name];
      return <label key={prefix + spec.name} className={`strat-field ${err ? "is-invalid" : ""}`}>
        <span className="strat-field-label">{spec.label}</span>
        <div className="strat-field-box">
          <input
            type="number"
            name={spec.name}
            data-strategy-field={spec.name}
            value={value}
            min={spec.min}
            max={spec.max}
            step="any"
            required={spec.required !== false}
            placeholder={spec.placeholder || ""}
            disabled={disabled}
            aria-invalid={Boolean(err)}
            onChange={event => onChange(spec.name, parseNumericInput(event.target))}
          />
          {spec.unit && <span className="strat-field-unit">{spec.unit}</span>}
        </div>
        {err && <small className="strat-field-error" role="alert">{err}</small>}
      </label>;
    })}
  </div>;
}

/** Render progressive inline method / applicability / source documentation. @param {object} props */
export function StrategyInfoCard({spec, fixed = false}) {
  if (!spec) return null;
  return <article className="strategy-spec-card strat-info-card" data-testid="strategy-spec-card">
    <header>
      <strong>{cleanStrategyText(spec.title)}</strong>
      <span className="strat-info-badge">{fixed ? "固定方法" : spec.badge === "builtin" || !spec.badge ? "内置" : cleanStrategyText(spec.badge)}</span>
    </header>
    {fixed && <p className="strat-fixed-note">当前仅注册一种计算方法，注册更多算法后可在此直接切换。</p>}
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
  const primarySpecs = useMemo(() => strategyFieldSpecs(slot.interface_id, activeId), [slot.interface_id, activeId]);
  const compareBSpecs = useMemo(() => {
    if (!compareEnabled || !compare?.strategy_b) return [];
    const primaryNames = new Set(primarySpecs.map(spec => spec.name));
    return strategyFieldSpecs(slot.interface_id, compare.strategy_b).filter(spec => !primaryNames.has(spec.name));
  }, [compareEnabled, compare?.strategy_b, slot.interface_id, primarySpecs]);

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
        {nonDefault && <span className="strat-nondefault-tag" title="当前选择偏离接口默认算法">◆ 非默认</span>}
        {mode === "fixed" && <span className="strat-fixed-tag">固定方法</span>}
      </div>
      <div className="strat-sec-actions">
        {nonDefault && !disabled && <button type="button" className="strat-icon-btn strat-reset-btn"
          data-strategy-reset={slot.interface_id} title="恢复接口默认策略"
          onClick={restoreDefault}><RotateCcw size={12}/><span>默认</span></button>}
        {showCompare && others.length > 0 && <button type="button" role="switch" aria-checked={compareEnabled}
          className={`strat-ab-pill ${compareEnabled ? "is-on" : ""}`}
          data-strategy-ab-toggle={slot.interface_id}
          title={compareEnabled ? "关闭 A/B 策略对比" : "开启当前接口 A/B 策略对比"}
          disabled={disabled}
          onClick={() => onChangeCompare?.(toggleSlotComparison(slot, activeId, compare, originalStrategies))}>
          <GitCompare size={12}/><span>A/B</span><i aria-hidden="true"/>
        </button>}
        <button type="button" className={`strat-icon-btn ${infoOpen ? "is-active" : ""}`}
          data-strategy-info-toggle={slot.interface_id}
          aria-expanded={infoOpen}
          aria-label={`${infoOpen ? "收起" : "查看"}${cleanStrategyText(slot.label)}方法说明`}
          title="查看物理方法、适用条件与参考来源"
          onClick={() => setInfoOpen(open => !open)}>
          <Info size={13}/>
        </button>
      </div>
    </header>

    {mode === "empty" && <p className="wf-error">该策略接口未注册可用实现。</p>}

    {mode === "fixed" && selectedSpec && <div className="strat-fixed-row" data-strategy-id={selectedSpec.id}>
      <span className="strat-fixed-name">{cleanStrategyText(selectedSpec.title)}</span>
      <span className="strat-badge-soft">{selectedSpec.badge === "builtin" || !selectedSpec.badge ? "内置" : cleanStrategyText(selectedSpec.badge)}</span>
    </div>}

    {(mode === "segmented" || mode === "grid") && <div
      className={`strat-control is-${mode}`}
      role="radiogroup"
      aria-label={cleanStrategyText(slot.label)}
    >
      {strategies.map(option => {
        const isSelected = option.id === activeId;
        const isDefault = option.id === slot.default_strategy_id;
        return <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={isSelected}
          data-strategy-id={option.id}
          disabled={disabled}
          title={cleanStrategyText(option.title) + (option.description ? "\n" + cleanStrategyText(option.description) : "")}
          className={`strat-seg-btn ${isSelected ? "is-selected" : ""}`}
          onMouseEnter={() => setHoveredId(option.id)}
          onMouseLeave={() => setHoveredId(null)}
          onFocus={() => setHoveredId(option.id)}
          onBlur={() => setHoveredId(null)}
          onClick={() => choose(option.id)}
        >
          {isSelected && <Check size={12} strokeWidth={2.8} className="strat-seg-check"/>}
          <span className="strat-seg-label">{shortStrategyTitle(option, slot)}</span>
          {isDefault && <span className="strat-default-dot" title="接口默认方法" aria-label="默认"/>}
        </button>;
      })}
    </div>}

    {mode === "select" && <div className="strat-select-wrap">
      <WorkflowSelect
        aria-label={cleanStrategyText(slot.label)}
        compact={compact}
        disabled={disabled}
        value={activeId}
        options={strategies.map(option => ({
          value: option.id,
          label: cleanStrategyText(option.title) + (option.id === slot.default_strategy_id ? " (默认)" : ""),
        }))}
        onChange={choose}
      />
    </div>}

    {!infoOpen && activeSpec?.description && <p className="strat-summary-line" title={cleanStrategyText(activeSpec.description)}>
      {hoveredId && hoveredId !== activeId ? `${shortStrategyTitle(activeSpec, slot)}：${cleanStrategyText(activeSpec.description)}` : cleanStrategyText(activeSpec.description)}
    </p>}

    <FieldGrid specs={primarySpecs} values={fieldValues} errors={fieldErrors} disabled={disabled} onChange={onChangeField}/>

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
        <FieldGrid specs={compareBSpecs} values={fieldValues} errors={fieldErrors} disabled={disabled}
          onChange={onChangeField} prefix="b:"/>
      </div>}
      {fieldErrors?._compare && <small className="strat-field-error" role="alert">{fieldErrors._compare}</small>}
    </div>}

    {infoOpen && <StrategyInfoCard spec={activeSpec} fixed={mode === "fixed"}/>}

    {!compact && sharedOwners.length > 1 && <p className="strat-shared-note">
      与 {sharedOwners.map(owner => owner.title).join("、")} 共享此策略
    </p>}
  </section>;
}
