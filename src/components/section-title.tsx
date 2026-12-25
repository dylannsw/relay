import type { ReactNode } from "react";

/**
 * A Settings page's heading, over an engraved line that runs the pane's full width (out through its px-8).
 * `action`: a button for the whole page, at the right edge, where the rows' own controls end.
 */
export function SectionTitle({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-6">
      {/* The heading's own height, so a taller button doesn't push the line below the other pages'. */}
      <div className="flex h-7 items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">{children}</h2>
        {action}
      </div>
      <div aria-hidden className="menu-divider menu-divider-strong -mx-8 mt-4" />
    </div>
  );
}
