import React, {useState} from "react";
import {Slot} from "radix-ui";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";

/**
 * Keep the child's own Radix state and slot (notably Switch and PopoverTrigger).
 * @param {React.ComponentProps<typeof Slot.Root>} props
 * @returns {React.JSX.Element}
 */
function TooltipTarget({"data-state": state, "data-slot": slot, ...props}) {
  return <Slot.Root {...props} data-tooltip-state={state} data-tooltip-trigger={slot}/>;
}

/**
 * Render one unified Tier-1 tooltip with optional keyboard shortcut cap, disabled-target reachability,
 * and automatic dismissal on click so collapse/layout transitions never leave orphaned popups.
 * @param {{
 *   label?: string,
 *   text?: string,
 *   shortcut?: string,
 *   side?: "top" | "right" | "bottom" | "left",
 *   align?: "start" | "center" | "end",
 *   sideOffset?: number,
 *   collisionPadding?: number,
 *   disabledWrap?: boolean,
 *   children: React.ReactElement,
 * }} props
 * @returns {React.JSX.Element}
 */
export function AppTooltip({
  label,
  text,
  shortcut,
  side = "bottom",
  align = "center",
  sideOffset = 6,
  collisionPadding = 8,
  disabledWrap = false,
  children,
}) {
  const [open, setOpen] = useState(false);
  const content = label ?? text;
  if (!content) return children;
  const isDisabled = Boolean(disabledWrap || children?.props?.disabled);
  return (
    <Tooltip open={open} onOpenChange={setOpen} disableHoverableContent>
      <TooltipTrigger asChild onClickCapture={() => setOpen(false)} onPointerDownCapture={() => setOpen(false)} onBlurCapture={() => setOpen(false)}>
        <TooltipTarget>
          {isDisabled
            ? <span className="inline-flex [&>:disabled]:pointer-events-none" tabIndex={0}
                aria-label={children.props["aria-label"] ?? content}>{children}</span>
            : children}
        </TooltipTarget>
      </TooltipTrigger>
      <TooltipContent side={side} align={align} sideOffset={sideOffset} collisionPadding={collisionPadding}>
        <span className="inline-flex items-center gap-1.5">
          <span>{content}</span>
          {shortcut && (
            <kbd className="rounded-[var(--wb-radius-control)] border border-[var(--wb-tooltip-kbd-border)] bg-[var(--wb-tooltip-kbd-bg)] px-1 py-0.5 font-mono text-[10px] leading-none text-[var(--wb-tooltip-kbd-fg)]">
              {shortcut}
            </kbd>
          )}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
