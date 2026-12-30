import React, {useRef} from "react";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import {cn} from "@/lib/utils";
import {useSlidingIndicator} from "../../workflow/TabsBar";

/**
 * L2 Bauhaus flat segmented switcher built on L1 Radix ToggleGroup with a shared sliding active indicator.
 * Supports keyboard navigation, compact/default sizing, and flat or underline presentation.
 * @param {{
 *   value: string,
 *   onValueChange?: (value: string) => void,
 *   onChange?: (value: string) => void,
 *   options: Array<{value: string, label: React.ReactNode, icon?: React.ReactNode, disabled?: boolean, title?: string, className?: string, itemProps?: object}>,
 *   size?: "xs" | "sm" | "default",
 *   variant?: "flat" | "underline",
 *   className?: string,
 *   "aria-label"?: string,
 * }} props
 * @returns {React.JSX.Element}
 */
export function SegmentedControl({
  value,
  onValueChange,
  onChange,
  options = [],
  size = "sm",
  variant = "flat",
  className = "",
  ...rest
}) {
  const groupRef = useRef(null);
  const {style: indicatorStyle, ready: indicatorReady, animated: indicatorAnimated} = useSlidingIndicator(
    groupRef,
    `${value ?? ""}:${options.length}`,
    {matchVertical: variant !== "underline"},
  );

  const handleChange = (next) => {
    if (!next) return;
    onValueChange?.(next);
    onChange?.(next);
  };

  const itemSizeClass = size === "xs"
    ? "min-h-[var(--wb-control-xs)] px-1.5 text-[length:var(--wb-text-xs)]"
    : size === "sm"
      ? "min-h-[var(--wb-control-sm)] px-2 text-[length:var(--wb-text-sm)]"
      : "min-h-[var(--wb-control-button-height)] px-2.5 text-[length:var(--wb-text-md)]";

  return (
    <ToggleGroup
      ref={groupRef}
      type="single"
      size={size}
      value={value}
      onValueChange={handleChange}
      data-slot="segmented-control"
      data-variant={variant}
      data-size={size}
      data-indicator-ready={indicatorReady ? "true" : "false"}
      className={cn(
        "wf-sliding-tabs",
        variant === "underline" ? "is-underline" : "is-pill",
        indicatorAnimated && "is-animated",
        variant === "underline"
          ? "rounded-none border-0 border-b border-[var(--wb-border-hairline)] bg-transparent p-0 gap-1"
          : "rounded-[var(--wb-radius-control)] border border-[var(--wb-border-hairline)] bg-[var(--wb-bg-muted)] p-0.5",
        className,
      )}
      {...rest}
    >
      <span className="wf-sliding-indicator" style={indicatorStyle} aria-hidden="true"/>
      {options.map((item) => {
        const {
          value: itemValue,
          label,
          icon,
          disabled,
          title,
          testId,
          className: itemClassName,
          itemProps,
        } = item;
        return (
          <ToggleGroupItem
            key={itemValue}
            value={itemValue}
            size={size}
            disabled={disabled}
            title={title}
            data-slot="segmented-control-item"
            data-value={itemValue}
            data-testid={testId}
            className={cn(
              "flex-none whitespace-nowrap shrink-0",
              itemSizeClass,
              variant === "underline" &&
                "rounded-none border-0 border-b-2 border-transparent bg-transparent data-[state=on]:border-[var(--wb-brand-primary)] data-[state=on]:bg-transparent data-[state=on]:shadow-none",
              itemClassName,
            )}
            {...itemProps}
          >
            {icon}
            {typeof label === "string" || typeof label === "number" ? <span>{label}</span> : label}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}
