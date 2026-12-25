import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent text-[13px] font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground border-primary shadow-xs hover:bg-primary/90 active:translate-y-[0.5px]",
        destructive:
          "bg-destructive text-white border-destructive shadow-xs hover:bg-destructive/90 active:translate-y-[0.5px] focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40",
        outline:
          "border-border bg-card text-card-foreground shadow-none hover:bg-accent hover:text-accent-foreground active:translate-y-[0.5px]",
        secondary:
          "bg-secondary text-secondary-foreground border-transparent hover:bg-secondary/80 active:translate-y-[0.5px]",
        ghost:
          "border-transparent bg-transparent hover:bg-accent hover:text-accent-foreground active:translate-y-[0.5px] dark:hover:bg-accent/50",
        link: "border-transparent bg-transparent text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 gap-1.5 rounded-md px-3 text-[13px]",
        xs: "h-6 gap-1 rounded-md px-2 text-[11.5px] [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 rounded-md px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-[38px] gap-[7px] rounded-md px-4 text-[13.5px]",
        icon: "size-8 p-0 rounded-md",
        "icon-xs": "size-6 p-0 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 p-0 rounded-md [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-[38px] p-0 rounded-md",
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
