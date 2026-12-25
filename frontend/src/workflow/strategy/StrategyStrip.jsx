import {Hint} from "../../workbench/forms/SchemaForm";
import {Pencil} from "lucide-react";
import {Button} from "@/components/ui/button";
/** Compact strategy bar embedded inside ReactFlow module cards for 1-click quick editing. */
import React from "react";
import {ChevronDown, ChevronRight, Info} from "lucide-react";
import {
  cleanStrategyText, formatStripStrategyValue, isNonDefaultStrategy, prioritizeSlots,
} from "./strategyModel";

/** Render aligned strategy rows at the bottom of a modular canvas card. @param {object} props */
export function StrategyStrip({slots, project, draft, compare, issues, activeInterfaceId, locked, onOpenQuick}) {
  if (!slots?.length) return null;
  const {visible, overflow} = prioritizeSlots(slots, {strategies: draft?.strategies, compare, issues});
  const overflowNonDefault = overflow.filter(slot => isNonDefaultStrategy(slot, draft?.strategies)).length;

  return <div className="wf-strat-strip nodrag nopan nowheel" onDoubleClick={event => event.stopPropagation()}>
    {visible.map(slot => {
      const switchable = (slot.strategies?.length || 0) > 1;
      const nonDefault = isNonDefaultStrategy(slot, draft?.strategies);
      const isCompared = compare?.interface_id === slot.interface_id;
      const valueText = formatStripStrategyValue(slot, draft, project);
      const isActive = activeInterfaceId === slot.interface_id;
      return <Hint key={slot.interface_id} side="top"
        text={`${cleanStrategyText(slot.label)}：${valueText}${nonDefault ? "，已切换策略" : ""}${switchable ? "（点击快捷切换）" : "（查看说明）"}`}>
        <Button variant="ghost" size="sm"
          type="button"
          disabled={locked}
          data-subnode-slot={slot.interface_id}
          data-parent-id={slot.nodeId}
          data-non-default={nonDefault ? "true" : "false"}
          aria-haspopup="dialog"
          aria-expanded={isActive}
          className={`wf-strat-row ${isActive ? "is-open" : ""} ${nonDefault ? "is-non-default" : ""} ${switchable ? "" : "is-fixed"}`}
          onClick={event => {
            event.stopPropagation();
            onOpenQuick({anchor: event.currentTarget, slot, nodeId: slot.nodeId});
          }}
        >
          <span className="wf-strat-name">{cleanStrategyText(slot.label)}</span>
          <span className="wf-strat-meta">
            <span className="wf-strat-val">{valueText}</span>
            {nonDefault && <Pencil size={12} aria-label="已切换策略"/>}
            {isCompared && <span className="wf-strat-ab">A/B</span>}
            {switchable ? <ChevronDown size={11} className="wf-strat-icon"/> : <Info size={11} className="wf-strat-icon"/>}
          </span>
        </Button>
      </Hint>;
    })}
    {overflow.length > 0 && <Button variant="ghost" size="sm"
      type="button"
      disabled={locked}
      className="wf-strat-row is-overflow"
      data-subnode-overflow="true"
      aria-haspopup="dialog"
      onClick={event => {
        event.stopPropagation();
        onOpenQuick({anchor: event.currentTarget, slots, slot: overflow[0], nodeId: overflow[0].nodeId, showAll: true});
      }}
    >
      <span className="wf-strat-name">其他 {overflow.length} 项策略</span>
      <span className="wf-strat-meta">
        {overflowNonDefault > 0 && <span className="wf-count-badge is-amber">{overflowNonDefault}</span>}
        <ChevronRight size={11} className="wf-strat-icon"/>
      </span>
    </Button>}
  </div>;
}
