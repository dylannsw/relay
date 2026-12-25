/** The departure board's frame (code/flap-board.tsx), which every empty-state drawing shares so their titles line up. */
const BOARD = { width: 352, height: 204, top: 8, tall: 180 };
/** How tall a standing object is in it: a tenth taller than the board, as it's so much narrower. */
const TALL = BOARD.tall * 1.1;

/** The viewBox that stands a drawing in that frame, from its topmost to its lowest point, centred on `cx`. */
export function standingView(top: number, bottom: number, cx: number): string {
  const unit = (bottom - top) / TALL;
  const width = BOARD.width * unit;
  return [cx - width / 2, top - BOARD.top * unit, width, (BOARD.height - BOARD.tall + TALL) * unit].map((n) => +n.toFixed(2)).join(" ");
}
