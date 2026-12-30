import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-[var(--wb-radius-control)] border border-transparent font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] focus-visible:border-[var(--wb-brand-ring)] focus-visible:ring-[2px] focus-visible:ring-[var(--wb-brand-focus-shadow)] aria-invalid:border-[var(--wb-status-fail)] [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--wb-brand-primary)] text-[color:var(--wb-brand-primary-fg)] [a&]:hover:bg-[var(--wb-brand-primary-hover)]",
        secondary:
          "bg-[var(--wb-bg-selected)] text-[color:var(--wb-ink-secondary)] [a&]:hover:bg-[var(--wb-control-hover-bg)]",
        destructive:
          "bg-[var(--wb-status-fail)] text-[color:var(--wb-status-fail-fg)] [a&]:hover:bg-[var(--wb-status-fail-hover)]",
        outline:
          "border-[var(--wb-border-strong)] text-[color:var(--wb-ink-primary)] [a&]:hover:bg-[var(--wb-bg-accent)] [a&]:hover:text-[color:var(--wb-ink-accent)]",
        ghost:
          "[a&]:hover:bg-[var(--wb-bg-accent)] [a&]:hover:text-[color:var(--wb-ink-accent)]",
        link: "text-[color:var(--wb-brand-primary)] underline-offset-4 [a&]:hover:underline",
      },
      size: {
        sm: "px-1.5 py-0 text-[length:var(--wb-text-xs)]",
        default: "px-2 py-0.5 text-[length:var(--wb-text-sm)]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-size={size}
      className={cn(badgeVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
