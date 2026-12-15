import { IconArrowDown } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { quick } from "@/lib/motion";

/**
 * The round "jump to the latest message" button, shared by Chats and Code sessions: centred over the
 * conversation, just above the composer, with a count of what arrived while you were scrolled up.
 * `bottom` is the gap above the conversation's bottom edge (the composer's height plus a margin).
 */
export function JumpToLatest({
  show,
  bottom,
  unseen = 0,
  onClick,
}: {
  show: boolean;
  bottom: number;
  unseen?: number;
  onClick: () => void;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ bottom }}>
      <AnimatePresence>
        {show && (
          <motion.div
            className="pointer-events-auto"
            initial={{ opacity: 0, scale: 0.9, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 4 }}
            transition={quick}
          >
            <Button
              variant="outline"
              size="icon"
              className="relative rounded-full bg-background shadow-md hover:bg-muted dark:bg-background dark:hover:bg-muted"
              onClick={onClick}
            >
              <IconArrowDown />
              <span className="sr-only">Jump to latest</span>
              {unseen > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 font-semibold text-primary-foreground">
                  {unseen}
                </span>
              )}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
