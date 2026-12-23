import React, {useRef, useState} from "react";
import {Select as Primitive} from "radix-ui";
import {Select, SelectTrigger, SelectValue, SelectContent, SelectItem} from "@/components/ui/select";
import "./select.css";

/** Normalize string or object option descriptors into uniform entries. @param {Array} options */
function normalizeOptions(options) {
  return (options || []).map(item => {
    if (typeof item === "string") return {value: item, label: item};
    if (Array.isArray(item)) return {value: String(item[0]), label: String(item[1])};
    return {
      value: String(item.value ?? ""),
      label: String(item.label ?? item.value ?? ""),
      disabled: !!item.disabled,
      badge: item.badge,
      badgeTone: item.badgeTone,
    };
  });
}


/** Keep the original string-valued API and route native modal portals into the browser top layer. @param {object} props */
export function WorkflowSelect({value, options, onChange, disabled = false, placeholder = "请选择", className = "",
  align = "left", compact = false, title, ...props}) {
  const trigger = useRef(null);
  const [container, setContainer] = useState(null);
  const items = normalizeOptions(options);
  const selected = items.find(item => item.value === String(value ?? ""));
  const contentProps = {position: "popper", align: align === "right" ? "end" : "start",
    collisionPadding: 8, sideOffset: 3, className: "wf-select-menu", "aria-label": props["aria-label"]};
  const choices = items.map(item => <SelectItem className="wf-select-option" key={item.value}
    value={"v:" + item.value} disabled={item.disabled} data-option-value={item.value}>
    <span className="wf-select-option-text">{item.label}</span>
    {item.badge != null && <span className={"wf-count-badge is-" + (item.badgeTone || "normal")}>{item.badge}</span>}
  </SelectItem>);
  return <Select disabled={disabled} value={selected ? "v:" + selected.value : ""}
    onValueChange={id => onChange(id.slice(2))}
    onOpenChange={open => { if (open) setContainer(trigger.current?.closest("dialog[open]")); }}>
    <SelectTrigger {...props} ref={trigger} data-value={String(value ?? "")} size={compact ? "sm" : "default"}
      title={title || selected?.label || placeholder} className={["wf-select", compact && "is-compact", className].filter(Boolean).join(" ")}>
      <SelectValue placeholder={placeholder}><span className="wf-select-label">{selected?.label}</span></SelectValue>
      {selected?.badge != null && <span className={"wf-count-badge is-" + (selected.badgeTone || "normal")}>{selected.badge}</span>}
    </SelectTrigger>
    {container ? <Primitive.Portal container={container}><Primitive.Content {...contentProps}>
      <Primitive.Viewport>{choices}</Primitive.Viewport>
    </Primitive.Content></Primitive.Portal> : <SelectContent {...contentProps}>{choices}</SelectContent>}
  </Select>;
}
