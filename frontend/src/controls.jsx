import React, {useState} from "react";
import {ChevronDown, ChevronUp} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from "@/components/ui/collapsible";
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@/components/ui/select";
import {cn} from "@/lib/utils";

/** Render a consistently styled Radix select with a labelled trigger and option list. */
export function Choice({id, name, value, defaultValue, options, onChange, label, placeholder, className, disabled}) {
  return <Select {...{name, value, defaultValue, disabled}} onValueChange={onChange}>
    <SelectTrigger id={id} aria-label={label} className={cn("min-w-0 w-full bg-card", className)}>
      <SelectValue placeholder={placeholder} />
    </SelectTrigger>
    <SelectContent position="popper" align="start" sideOffset={5}>
      {options.map(([key, title]) => <SelectItem key={key} value={key}>{title}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/**
 * Keep headings static and put expansion on a dedicated shadcn button.
 * @param {object} props Disclosure copy, content and optional controlled open state.
 * @returns {React.JSX.Element} A keyboard-accessible disclosure.
 */
export function Disclosure({
  title, caption, action = "查看参数", closeAction = "收起参数", defaultOpen = false, children, className,
  open: controlledOpen, onOpenChange,
}) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? localOpen;
  return <Collapsible open={open} onOpenChange={onOpenChange ?? setLocalOpen} className={cn("min-w-0 rounded-lg border bg-card", className)}>
    <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5">
      <div className="min-w-0">
        <div className="break-words text-sm font-medium">{title}</div>
        {caption && <div className="mt-0.5 text-xs text-muted-foreground">{caption}</div>}
      </div>
      <CollapsibleTrigger asChild>
        <Button type="button" size="sm" variant={open ? "secondary" : "outline"}
            aria-label={(open ? closeAction : action) + " / " + title} className="shrink-0">
          {open ? closeAction : action}{open ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </CollapsibleTrigger>
    </div>
    <CollapsibleContent className="min-w-0 border-t px-3 py-3">{children}</CollapsibleContent>
  </Collapsible>;
}
