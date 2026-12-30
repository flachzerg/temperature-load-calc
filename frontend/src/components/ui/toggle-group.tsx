"use client"

import * as React from "react"
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"

function ToggleGroup({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> & {
  variant?: "default" | "outline"
  size?: "xs" | "sm" | "default"
}) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-[var(--wb-radius-control)] border border-[var(--wb-border-hairline)] p-0.5",
        variant === "outline" ? "bg-[var(--wb-bg-surface)]" : "bg-[var(--wb-bg-muted)]",
        className
      )}
      {...props}
    />
  )
}

function ToggleGroupItem({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & {
  size?: "xs" | "sm" | "default"
}) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-size={size}
      className={cn(
        "inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--wb-radius-control)] border border-transparent px-2 py-1 text-[length:var(--wb-text-sm)] font-medium text-[var(--wb-ink-secondary)] transition-colors outline-none hover:bg-[var(--wb-control-hover-bg)] hover:text-[var(--wb-ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--wb-brand-focus-shadow)] disabled:pointer-events-none disabled:opacity-50 data-[state=on]:border-[var(--wb-border-strong)] data-[state=on]:bg-[var(--wb-bg-surface)] data-[state=on]:font-semibold data-[state=on]:text-[var(--wb-ink-primary)] data-[state=on]:shadow-[var(--wb-shadow-control)]",
        size === "xs"
          ? "min-h-[var(--wb-control-xs)] text-[length:var(--wb-text-xs)]"
          : size === "sm"
            ? "min-h-[var(--wb-control-sm)] text-[length:var(--wb-text-sm)]"
            : "min-h-[var(--wb-control-button-height)]",
        className
      )}
      {...props}
    />
  )
}

export { ToggleGroup, ToggleGroupItem }
