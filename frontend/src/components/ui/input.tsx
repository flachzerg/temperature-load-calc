import * as React from "react"
import { cn } from "@/lib/utils"

function Input({
  className,
  type,
  size = "default",
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & {
  size?: "xs" | "sm" | "default"
}) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size}
      className={cn(
        "w-full min-w-0 rounded-[var(--wb-radius-control)] border border-[var(--wb-border-input)] bg-[var(--wb-bg-input)] px-2.5 py-1 text-[length:var(--wb-text-md)] text-[color:var(--wb-ink-primary)] shadow-[var(--wb-shadow-control)] transition-[color,border-color,box-shadow,background-color] outline-none selection:bg-[var(--wb-brand-primary)] selection:text-[color:var(--wb-brand-primary-fg)] file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-[length:var(--wb-text-sm)] file:font-medium file:text-[color:var(--wb-ink-primary)] placeholder:text-[color:var(--wb-ink-muted)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--wb-bg-input-disabled)] disabled:text-[color:var(--wb-ink-muted)] disabled:opacity-70 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
        size === "xs"
          ? "h-[var(--wb-control-xs)] px-2 text-[length:var(--wb-text-xs)]"
          : size === "sm"
            ? "h-[var(--wb-control-sm)] px-2 text-[length:var(--wb-text-sm)]"
            : "h-[var(--wb-control-input-height)]",
        "focus-visible:border-[var(--wb-brand-ring)] focus-visible:ring-[2px] focus-visible:ring-[var(--wb-brand-focus-shadow)]",
        "aria-invalid:border-[var(--wb-status-fail)] aria-invalid:bg-[var(--wb-status-invalid-bg)]",
        className
      )}
      {...props}
    />
  )
}

export { Input }
