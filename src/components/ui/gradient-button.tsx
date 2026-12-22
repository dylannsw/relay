import * as React from "react"
import { useAppearance } from "@/appearance"
import { Button } from "@/components/ui/button"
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
 */
function GradientButton({
  className,
  onPointerEnter,
  onPointerLeave,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant">) {
  const { gradientLook } = useAppearance()
  return (
    <Button
      data-look={gradientLook}
      className={cn("gradient-button", className)}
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

export { GradientButton }
