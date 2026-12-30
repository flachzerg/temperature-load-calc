import React from "react";
import {Input} from "@/components/ui/input";
import {cn} from "@/lib/utils";

/**
 * L2 Bauhaus flat tabular-nums numeric field with inline engineering unit suffix.
 * Composes L1 Input exclusively without bypassing the component registry.
 * @param {{
 *   value?: string | number,
 *   onChange?: (value: string, event: React.ChangeEvent<HTMLInputElement>) => void,
 *   unit?: string,
 *   size?: "xs" | "sm" | "default",
 *   align?: "right" | "left",
 *   readOnly?: boolean,
 *   invalid?: boolean,
 *   disabled?: boolean,
 *   className?: string,
 *   inputClassName?: string,
 * }} props
 * @returns {React.JSX.Element}
 */
export function FlatNumeric({
  value = "",
  onChange,
  unit = "",
  size = "default",
  align = "right",
  readOnly = false,
  invalid = false,
  disabled = false,
  className = "",
  inputClassName = "",
  step = "any",
  ...rest
}) {
  const heightClass = size === "xs"
    ? "h-[var(--wb-control-xs)]"
    : size === "sm"
      ? "h-[var(--wb-control-sm)]"
      : "h-[var(--wb-control-input-height)]";

  return (
    <div
      data-slot="flat-numeric"
      data-size={size}
      data-invalid={invalid ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      className={cn(
        "inline-flex min-w-0 items-center rounded-[var(--wb-radius-control)] border border-[var(--wb-border-input)] bg-[var(--wb-bg-input)] transition-colors",
        "focus-within:border-[var(--wb-brand-ring)] focus-within:ring-2 focus-within:ring-[var(--wb-brand-focus-shadow)]",
        invalid && "border-[var(--wb-status-fail)] bg-[var(--wb-status-invalid-bg)]",
        disabled && "bg-[var(--wb-bg-input-disabled)] opacity-70",
        heightClass,
        className,
      )}
    >
      <Input
        type="number"
        step={step}
        value={value}
        readOnly={readOnly}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        size={size}
        onChange={(event) => onChange?.(event.target.value, event)}
        className={cn(
          "h-full min-w-0 flex-1 border-0 bg-transparent px-2 py-0 font-mono text-[length:var(--wb-text-sm)] tabular-nums shadow-none focus-visible:ring-0",
          align === "right" ? "text-right" : "text-left",
          inputClassName,
        )}
        {...rest}
      />
      {unit && (
        <span
          data-slot="flat-numeric-unit"
          className="shrink-0 select-none border-l border-[var(--wb-border-hairline)] px-1.5 font-mono text-[length:var(--wb-text-xs)] text-[var(--wb-ink-muted)]"
        >
          {unit}
        </span>
      )}
    </div>
  );
}
