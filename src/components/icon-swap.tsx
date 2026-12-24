import { isValidElement, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { quick } from "@/lib/motion";
import { cn } from "@/lib/utils";

const GONE = { opacity: 0, filter: "blur(2px)" };
// No filter at rest: even a blur of 0 would give every icon a layer of its own.
const SHOWN = { opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } };

const kinds = new Map<unknown, string>();

/** What tells one icon from another: its key if it has one, otherwise its component. */
function kindOf(type: unknown, key: string | null): string {
  if (key !== null) return `key-${key}`;
  let kind = kinds.get(type);
  if (!kind) kinds.set(type, (kind = `kind-${kinds.size}`));
  return kind;
}

/**
 * An icon that changes into another in the same place: `<IconSwap>{open ? <IconX /> : <IconMenu />}</IconSwap>`.
 * The two cross-fade through a little blur, which blends them so it reads as one icon changing rather than two
 * overlapping. A different component is a different icon; one component that draws several (ProviderIcon,
 * StatusIcon) needs a `key`. A new size or colour alone changes at once.
 * Two of different widths are centred on each other; at the end of a row, `justify-items-end` keeps their right
 * edges together, so the one that stays never shifts.
 *
 * `data-icon-swap` lets Button and styles.css treat it as the icon it holds.
 */
export function IconSwap({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span data-icon-swap="" className={cn("inline-grid shrink-0 items-center justify-items-center *:col-start-1 *:row-start-1", className)}>
      <AnimatePresence initial={false}>
        {isValidElement(children) && (
          <motion.span
            key={kindOf(children.type, children.key)}
            className="flex"
            initial={GONE}
            animate={SHOWN}
            exit={{ ...GONE, pointerEvents: "none" }}
            transition={quick}
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}
