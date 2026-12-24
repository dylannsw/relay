import * as React from "react"
import { cn } from "@/lib/utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

function TooltipProvider({
  delayDuration = 0,
  // Tooltips never take the pointer (see styles.css), so close as soon as it leaves the trigger.
  disableHoverableContent = true,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      disableHoverableContent={disableHoverableContent}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      // Focus shows it only when it came from the keyboard, not from a menu or dialog closing.
      onFocus={(e) => {
        onFocus?.(e)
        if (!e.currentTarget.matches(":focus-visible")) e.preventDefault()
      }}
      {...props}
    />
  )
}

/** How far a tooltip is from its trigger. */
const TOOLTIP_GAP = 5

/** A tooltip's box and its entrance and exit, for one placed otherwise too (strip-tip.tsx). */
const tooltipBox = (...className: (string | undefined)[]) =>
  cn(
    "inline-flex w-fit max-w-xs items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-popover-foreground has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
    ...className
  )

function TooltipContent({
  className,
  // Relay shows every tooltip below its trigger unless a caller asks otherwise.
  side = "bottom",
  sideOffset = TOOLTIP_GAP,
  // Never closer than this to the window's edge: it slides along its trigger, or flips to the other side.
  collisionPadding = 8,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={tooltipBox("z-50 origin-(--radix-tooltip-content-transform-origin)", className)}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TOOLTIP_GAP, tooltipBox, TooltipContent, TooltipProvider, TooltipTrigger }
