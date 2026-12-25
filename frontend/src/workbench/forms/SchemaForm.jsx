import React, {useEffect, useId, useState} from "react";
import {Input} from "@/components/ui/input";
import {Checkbox} from "@/components/ui/checkbox";
import {Switch} from "@/components/ui/switch";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import {Label} from "@/components/ui/label";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {WorkflowSelect} from "../../workflow/Select";
import {EntityReference} from "./EntityReference";
import {fieldError, readBinding, writeBinding} from "./bindings";

/** Attach a registered tooltip without replacing the interactive element. @param {object} props */
export function Hint({text, children}) {
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent>{text}</TooltipContent></Tooltip>;
}

/** Stage text locally until blur and keep invalid drafts outside project history. @param {object} props */
export function FieldControl({field, project, value, onChange, disabled, ...props}) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { setDraft(null); setError(""); }, [value]);
  const common = {"aria-label": field.label, "data-field": field.name, disabled: disabled || field.readonly, ...props};
  if (field.type === "boolean") {
    const Control = field.control === "switch" ? Switch : Checkbox;
    return <Control {...common} checked={Boolean(value)} onCheckedChange={checked => onChange(checked === true)}/>;
  }
  if (field.type === "entity_ref") return <EntityReference {...common} {...{field, project, value, onChange}}/>;
  if (field.type === "enum") {
    const options = field.choices.map(item => typeof item === "object" ? item : {value: item, label: item});
    if (field.control === "toggle") return <ToggleGroup type="single" {...common} value={value}
      onValueChange={next => { if (next) onChange(next); }}>
      {options.map(item => <ToggleGroupItem key={item.value} value={item.value}>{item.label}</ToggleGroupItem>)}
    </ToggleGroup>;
    return <WorkflowSelect compact {...common} {...{value, options, onChange}}/>;
  }
  const numeric = field.type !== "string";
  return <div className="wb-input">
    <Input {...common} type={numeric ? "number" : "text"} min={field.min} max={field.max}
      step={field.type === "integer" ? 1 : "any"} aria-invalid={!!error} value={draft ?? value ?? ""}
      onChange={event => { setDraft(event.target.value); setError(""); }}
      onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); setDraft(null); setError(""); }
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
      }}
      onBlur={() => {
        if (draft == null) return;
        const next = draft === "" && field.required === false ? null : numeric && draft !== "" ? Number(draft) : draft;
        const message = fieldError(field, next);
        setError(message);
        if (message) return;
        setDraft(null);
        if (next !== value) onChange(next);
      }}/>
    {error && <small role="alert">{error}</small>}
  </div>;
}

/** Render typed scalar bindings as independent undoable edits. @param {object} props */
export function SchemaForm({fields = [], project, context, disabled, onChange}) {
  const prefix = useId();
  return <div className="wb-fields">{fields.map(field => {
    const id = prefix + field.name;
    return <div key={field.name} className="wb-field">
      <Label htmlFor={id}>{field.label}{field.unit && <small>{field.unit}</small>}</Label>
      <FieldControl {...{id, field, project, disabled}} value={readBinding(project, field.binding, context) ?? field.default}
        onChange={value => onChange(writeBinding(project, field.binding, value, context))}/>
    </div>;
  })}</div>;
}
