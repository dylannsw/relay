import * as React from "react"
import { IconChevronDown } from "@tabler/icons-react"
import { useAppearance } from "@/appearance"
import { Tip } from "@/components/tip"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/** How much faster the glows drift while the pointer is over the button. */
const HOVER_RATE = 2

/**
 * Changes the speed of the drift from wherever it is now. A shorter animation-duration on :hover
 * would restart the timing part-way and make the glows jump.
 */
function setDriftRate(el: HTMLElement, rate: number) {
  for (const animation of el.getAnimations({ subtree: true })) {
    if (animation instanceof CSSAnimation && animation.animationName.startsWith("gradient-button-"))
      animation.updatePlaybackRate(rate)
  }
}

/**
 * Button with a blue gradient that drifts slowly, and faster under the pointer. Its look (white or
 * navy text) is chosen in Settings > Appearance. Sizes, corners, label and icons are Button's own;
 * .gradient-button in styles.css paints the surface.
 *
 * For a button that is on or off (a filter, one choice of a group), pass `on`: off, it is the plain
 * outline button.
 */
function GradientButton({
  on = true,
  className,
  onPointerEnter,
  onPointerLeave,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant"> & { on?: boolean }) {
  const { gradientLook } = useAppearance()
  return (
    <Button
      variant={on ? "default" : "outline"}
      data-look={on ? gradientLook : undefined}
      className={cn(on && "gradient-button", className)}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        setDriftRate(event.currentTarget, HOVER_RATE)
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        setDriftRate(event.currentTarget, 1)
      }}
      {...props}
    />
  )
}

/**
 * An on/off button joined to a chevron that opens a menu of related choices. The frame carries the
 * surface (the outline button's, or the gradient while it's on) and the halves are see-through, so
 * the gradient runs across both with no seam and the size is the same on and off.
 * `children` are the main half's icon and label; `menu` is a DropdownMenuContent.
 */
function GradientSplitButton({
  on,
  menuLabel,
  menu,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size"> & {
  on: boolean
  /** Names the chevron, which has no text of its own. */
  menuLabel: string
  menu: React.ReactNode
}) {
  const { gradientLook } = useAppearance()
  // No press nudge: it would pull the halves apart.
  const half = cn(
    "h-full rounded-none border-0 active:not-aria-[haspopup]:scale-100",
    on && "hover:bg-current/10 hover:text-inherit aria-expanded:bg-current/10 aria-expanded:text-inherit"
  )
  return (
    <div
      role="group"
      data-slot="gradient-split-button"
      data-look={on ? gradientLook : undefined}
      className={cn(
        "flex h-9.5 shrink-0 overflow-hidden rounded-[10px] corner-smooth border",
        on ? "gradient-button border-transparent" : "border-border bg-background dark:border-input dark:bg-input/30",
        className
      )}
      onPointerEnter={(event) => setDriftRate(event.currentTarget, HOVER_RATE)}
      onPointerLeave={(event) => setDriftRate(event.currentTarget, 1)}
    >
      <Button variant="ghost" size="sm" aria-pressed={on} className={half} {...props}>
        {children}
      </Button>
      <span aria-hidden className={cn("w-px shrink-0", on ? "bg-current/30" : "bg-border dark:bg-input")} />
      <DropdownMenu>
        <Tip label={menuLabel} align="end">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" aria-label={menuLabel} className={cn(half, "w-8 px-0")}>
              <IconChevronDown />
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        {menu}
      </DropdownMenu>
    </div>
  )
}

export { GradientButton, GradientSplitButton }
