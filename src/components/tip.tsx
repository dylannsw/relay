import { useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { bindingOf, useShortcutBindings, type ShortcutId } from "@/shortcuts";

/** Whether any of its one-line text runs out of room. */
const isCut = (el: HTMLElement) => [el, ...el.querySelectorAll<HTMLElement>(".truncate")].some((x) => x.scrollWidth > x.clientWidth);

/**
 * A tooltip round one element. It should tell what isn't already on screen: an icon's name, a shortcut, a full
 * path. A button with its own text gives only `shortcut`; a name that may be cut off sets `cut`, and shows its
 * tooltip only when it is. With nothing to say (an action with no key assigned) none shows.
 *
 * Place it with `align`: "end" for a button at the right of its panel, so their right edges line up, "start" for
 * one at the left. It keeps clear of the window's edges by itself (TooltipContent).
 */
export function Tip({ label, shortcut, keys, cut, className, children, ...place }: {
  label?: ReactNode;
  shortcut?: ShortcutId;
  /** A fixed key, such as "Escape". */
  keys?: string;
  cut?: boolean;
  children: ReactElement;
} & Pick<ComponentProps<typeof TooltipContent>, "side" | "align" | "className">) {
  useShortcutBindings();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const says = !!label || !!(shortcut ? bindingOf(shortcut) : keys);
  return (
    <Tooltip open={open && says} onOpenChange={(o) => setOpen(o && (!cut || (!!trigger.current && isCut(trigger.current))))}>
      {/* Not the styled TooltipTrigger: its data-slot would replace the element's own. */}
      <TooltipPrimitive.Trigger
        asChild
        ref={trigger}
        // Focus shows it only when it came from the keyboard, not from a menu or dialog closing.
        onFocus={(e) => {
          if (!e.currentTarget.matches(":focus-visible")) e.preventDefault();
        }}
      >
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipContent {...place} className={cn(!label && "px-1.5", className)}>
        {label && <span className="min-w-0 wrap-anywhere">{label}</span>}
        <ShortcutKbd id={shortcut} keys={keys} />
      </TooltipContent>
    </Tooltip>
  );
}
