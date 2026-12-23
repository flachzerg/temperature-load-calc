import React, {useState} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@/components/ui/select";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";

/** Bind an accessible Radix description to a control or SVG group. @param {object} props */
export function Hint({text, children}) {
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent>{text}</TooltipContent></Tooltip>;
}

/** Show the reason for blocked actions on a focusable wrapper. @param {object} props */
export function Action({label, icon:Icon, blocked, disabled, onClick, ...props}) {
  return <Hint text={blocked || label}><span className="tc-inline" tabIndex={blocked ? 0 : undefined}>
    <Button {...props} type="button" variant="ghost" size="icon-xs" aria-label={label} disabled={disabled || !!blocked} onClick={onClick}>
      <Icon size={14}/>
    </Button>
  </span></Hint>;
}

/** Preserve incomplete numeric input during typing and publish only valid values. @param {object} props */
export function Numeric({value, label, onChange, disabled, scale = 1, min = 0, max, integer, optional, ...props}) {
  const [draft, setDraft] = useState(null);
  const display = value == null ? "" : Number((value * scale).toPrecision(12));
  return <Input {...props} aria-label={label} type="number" min={min ?? undefined} max={max} step={integer ? 1 : "any"}
    value={draft ?? display} disabled={disabled} onBlur={() => setDraft(null)} onChange={event => {
      const input = event.currentTarget;
      setDraft(input.value);
      if (input.value === "" && optional && !input.validity.badInput) onChange(null);
      else if (input.validity.valid && Number.isFinite(input.valueAsNumber)) onChange(input.valueAsNumber / scale);
    }}/>;
}

/** Display live entity references through registered Select primitives. @param {object} props */
export function Choice({options, value, label, onChange, disabled}) {
  return <Select value={value ?? ""} onValueChange={onChange} disabled={disabled || !options.length}>
    <SelectTrigger aria-label={label} size="sm"><SelectValue placeholder="未绑定"/></SelectTrigger>
    <SelectContent position="popper" className="z-[2700]">{options.map(row =>
      <SelectItem key={row.id} value={row.id} disabled={row.disabled}>{row.name || row.label || row.id}</SelectItem>)}</SelectContent>
  </Select>;
}
