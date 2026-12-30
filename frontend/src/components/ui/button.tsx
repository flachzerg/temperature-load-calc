import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--wb-radius-control)] border border-transparent text-[length:var(--wb-text-md)] font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 outline-none select-none focus-visible:border-[var(--wb-brand-ring)] focus-visible:ring-[2px] focus-visible:ring-[var(--wb-brand-focus-shadow)] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-[var(--wb-status-fail)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--wb-brand-primary)] text-[color:var(--wb-brand-primary-fg)] border-[var(--wb-brand-primary)] shadow-[var(--wb-shadow-control)] hover:bg-[var(--wb-brand-primary-hover)] hover:border-[var(--wb-brand-primary-hover)] hover:text-[color:var(--wb-brand-primary-fg)] active:bg-[var(--wb-brand-primary-active)] active:translate-y-[0.5px]",
        destructive:
          "bg-[var(--wb-status-fail)] text-[color:var(--wb-status-fail-fg)] border-[var(--wb-status-fail)] shadow-[var(--wb-shadow-control)] hover:bg-[var(--wb-status-fail-hover)] hover:border-[var(--wb-status-fail-hover)] hover:text-[color:var(--wb-status-fail-fg)] active:bg-[var(--wb-status-fail-active)] active:translate-y-[0.5px]",
        outline:
          "border-[var(--wb-control-border)] bg-[var(--wb-control-bg)] text-[color:var(--wb-ink-primary)] shadow-[var(--wb-shadow-control)] hover:bg-[var(--wb-control-hover-bg)] hover:border-[var(--wb-control-border-hover)] hover:text-[color:var(--wb-ink-accent)] active:bg-[var(--wb-control-active-bg)] active:translate-y-[0.5px]",
        secondary:
          "bg-[var(--wb-bg-accent)] text-[color:var(--wb-ink-secondary)] border-[var(--wb-border-hairline)] hover:bg-[var(--wb-control-hover-bg)] hover:border-[var(--wb-border-strong)] hover:text-[color:var(--wb-ink-primary)] active:bg-[var(--wb-control-active-bg)] active:translate-y-[0.5px]",
        ghost:
          "border-transparent bg-transparent text-inherit hover:bg-[var(--wb-control-hover-bg)] hover:text-[color:var(--wb-ink-accent)] active:bg-[var(--wb-control-active-bg)] active:translate-y-[0.5px]",
        link: "border-transparent bg-transparent text-[color:var(--wb-brand-primary)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-[var(--wb-control-button-height)] gap-1.5 px-3 text-[length:var(--wb-text-md)]",
        xs: "h-[var(--wb-control-xs)] gap-1 px-2 text-[length:var(--wb-text-xs)] [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--wb-control-sm)] gap-1.5 px-2.5 text-[length:var(--wb-text-sm)] [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-[var(--wb-control-lg)] gap-[7px] px-4 text-[length:var(--wb-text-lg)]",
        icon: "size-[var(--wb-control-button-height)] p-0",
        "icon-xs": "size-[var(--wb-control-xs)] p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-[var(--wb-control-sm)] p-0 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-[var(--wb-control-lg)] p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
