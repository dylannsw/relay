/** Lets a mouse wheel scroll a one-line row (tabs, chips) sideways while it's wider than its room. Returns the undo. */
export function wheelSideways(el: HTMLElement): () => void {
  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  };
  el.addEventListener("wheel", onWheel, { passive: false });
  return () => el.removeEventListener("wheel", onWheel);
}
