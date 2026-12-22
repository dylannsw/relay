import type { Transition } from "motion/react";

/**
 * One easing curve for the whole app (fast start, soft landing) so every animation
 * feels related. CSS animations use the same curve via `--ease-out-soft` in styles.css.
 */
export const ease = [0.22, 1, 0.36, 1] as const;

/** Small things: icons, buttons, chips, fades. */
export const quick: Transition = { duration: 0.16, ease };
/** Larger movement: rows collapsing, panels and pages swapping. */
export const smooth: Transition = { duration: 0.24, ease };
/** Things that slide to follow the pointer, like the active-filter pill. */
export const glide: Transition = { type: "spring", stiffness: 520, damping: 40, mass: 0.8 };

/** A browser tab closing, on Zen's timing and curve. */
export const tabClose = { duration: 0.2, ease: [0.32, 0.72, 0, 1] as const };
/** Browser tabs sliding to a new place in the sidebar, as in the user's Zen theme. */
export const tabSlide = { duration: 0.2, ease: [0.2, 0.9, 0.3, 1] as const };

/** How a lifted card (a calendar event, a task) trails the pointer: critically damped, settling in about 110 ms. */
export const trail = { stiffness: 900, damping: 52, mass: 0.75 };
/** How a lifted card's tilt follows its speed: quick and critically damped, so it never wobbles. */
export const tilt = { stiffness: 1000, damping: 63 };
