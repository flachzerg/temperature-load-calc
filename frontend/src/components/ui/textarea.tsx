import * as React from "react"
import { cn } from "@/lib/utils"

function Textarea({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<"textarea"> & {
  variant?: "default" | "composer"
  size?: "sm" | "default"
}) {
  return (
    <textarea
      data-slot="textarea"
      data-variant={variant}
      data-size={size}
      className={cn(
        "flex field-sizing-content min-h-16 w-full min-w-0 border bg-[var(--wb-bg-input)] text-[color:var(--wb-ink-primary)] shadow-[var(--wb-shadow-control)] transition-[color,border-color,box-shadow,background-color] outline-none placeholder:text-[color:var(--wb-ink-muted)] selection:bg-[var(--wb-brand-primary)] selection:text-[color:var(--wb-brand-primary-fg)]",
        "focus-visible:border-[var(--wb-brand-ring)] focus-visible:ring-[2px] focus-visible:ring-[var(--wb-brand-focus-shadow)]",
        "aria-invalid:border-[var(--wb-status-fail)] aria-invalid:bg-[var(--wb-status-invalid-bg)] aria-invalid:ring-[var(--wb-status-fail-border)]",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--wb-bg-input-disabled)] disabled:text-[color:var(--wb-ink-muted)] disabled:opacity-70",
        variant === "composer"
          ? "rounded-[var(--wb-radius-composer)] border-[var(--wb-border-strong)] bg-[var(--wb-bg-surface)]"
          : "rounded-[var(--wb-radius-control)] border-[var(--wb-border-input)]",
        size === "sm"
          ? "px-2 py-1.5 text-[length:var(--wb-text-sm)]"
          : "px-2.5 py-2 text-[length:var(--wb-text-md)]",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
