import type { ReactNode } from "react";
import desk from "../assets/browser/desk-dark.webp";

/** A picture drawn as dots on a 4px grid, 372 by 232px (saved at twice that). Never scaled, only cropped, so the dots stay even. */
const PICTURE = "absolute right-0 bottom-0 h-58 w-93 max-w-none";

/**
 * The card at the top of a Settings page for something Relay connects to: its icons, a title, a line of text and
 * a button on the left, a dotted picture on the right (the desk, unless it has its own). Keep `text` to two lines
 * in every state, so the card keeps its height when the state changes.
 */
export function PictureCard({ icons, title, text, action, picture }: { icons: ReactNode; title: ReactNode; text: ReactNode; action: ReactNode; picture?: string }) {
  return (
    <PictureCardFrame picture={picture}>
      <div className="flex items-center gap-2.5">{icons}</div>
      <div className="mt-5 max-w-full truncate text-sm font-semibold">{title}</div>
      <p className="mt-1 text-xs leading-snug text-pretty text-muted-foreground">{text}</p>
      <div className="mt-5">{action}</div>
    </PictureCardFrame>
  );
}

/** The same card with nothing on its left yet, while the state it shows is loading. */
export function PictureCardFrame({ children, picture = desk }: { children?: ReactNode; picture?: string }) {
  return (
    <div className="grid min-h-58.5 grid-cols-2 overflow-hidden rounded-xl border">
      <div data-lit-card="" className="relative flex min-w-0 flex-col items-start p-6 [--media-a:rgb(255_255_255/50%)]">{children}</div>
      <div aria-hidden className="relative overflow-hidden"><img src={picture} alt="" draggable={false} className={PICTURE} /></div>
    </div>
  );
}
