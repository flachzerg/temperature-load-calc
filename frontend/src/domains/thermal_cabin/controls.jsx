import React, {useState} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {WorkflowSelect} from "../../workflow/Select";
import {AppTooltip as Hint} from "../../workbench/ui/AppTooltip";

export {Hint};

/** Show the reason for blocked actions on a focusable wrapper. @param {object} props */
export function Action({label, icon:Icon, blocked, disabled, onClick, className = "", ...props}) {
  return <Hint text={blocked || label}>
    <Button {...props} type="button" variant="ghost" size="icon-xs" aria-label={label}
      className={["tc-action-btn", className].filter(Boolean).join(" ")}
      disabled={disabled || !!blocked} onClick={onClick}>
      <Icon size={14}/>
    </Button>
  </Hint>;
}

/** Preserve incomplete numeric input during typing and publish only valid values. @param {object} props */
export function Numeric({value, label, onChange, disabled, scale = 1, min = 0, max, integer, optional, className = "", ...props}) {
  const [draft, setDraft] = useState(null);
  const display = value == null ? "" : Number((value * scale).toPrecision(12));
  return <Input {...props} aria-label={label} type="number" min={min ?? undefined} max={max} step={integer ? 1 : "any"}
    className={["tc-num-input", className].filter(Boolean).join(" ")}
    value={draft ?? display} disabled={disabled} onBlur={() => setDraft(null)} onChange={event => {
      const input = event.currentTarget;
      setDraft(input.value);
      if (input.value === "" && optional && !input.validity.badInput) onChange(null);
      else if (input.validity.valid && Number.isFinite(input.valueAsNumber)) onChange(input.valueAsNumber / scale);
    }}/>;
}

/** Display live entity references through the shared WorkflowSelect primitive. @param {object} props */
export function Choice({options, value, label, onChange, disabled, placeholder = "未绑定", compact = true, className = ""}) {
  const items = (options ?? []).map(row => ({
    value: String(row.id ?? row.value ?? ""),
    label: String(row.name || row.label || row.id || ""),
    disabled: !!row.disabled,
  }));
  return <WorkflowSelect
    value={value ?? ""}
    options={items}
    onChange={onChange}
    disabled={disabled || !items.length}
    placeholder={placeholder}
    compact={compact}
    aria-label={label}
    className={["tc-choice", className].filter(Boolean).join(" ")}
  />;
}
