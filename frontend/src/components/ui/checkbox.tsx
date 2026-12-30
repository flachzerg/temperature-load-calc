"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { CheckIcon } from "lucide-react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer size-4 shrink-0 rounded-[var(--wb-radius-control)] border border-[var(--wb-border-input)] bg-[var(--wb-bg-input)] shadow-none transition-colors outline-none focus-visible:border-[var(--wb-brand-ring)] focus-visible:ring-[2px] focus-visible:ring-[var(--wb-brand-focus-shadow)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--wb-status-fail)] data-[state=checked]:border-[var(--wb-brand-primary)] data-[state=checked]:bg-[var(--wb-brand-primary)] data-[state=checked]:text-[var(--wb-brand-primary-fg)]",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        <CheckIcon className="size-3.5" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
