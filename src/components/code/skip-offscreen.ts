/**
 * Lets a conversation's messages skip layout and painting while they're out of view (`data-laid`,
 * styles.css), each one only after it has been laid out once, so the browser knows its height and
 * nothing jumps. That goes for the ones that arrive later too: when the agent's process ends, its
 * replies are read back from its saved file as new messages. A ref for the list itself.
 */
export function skipOffscreen(list: HTMLElement | null) {
  if (!list) return;
  let frame = 0;
  const mark = () => {
    // The second frame: the first lays them out, and the browser notes their heights at its end.
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        for (const el of list.querySelectorAll(":scope > :not([data-laid])")) el.setAttribute("data-laid", "");
      });
    });
  };
  const added = new MutationObserver(mark);
  added.observe(list, { childList: true });
  mark();
  return () => {
    added.disconnect();
    cancelAnimationFrame(frame);
  };
}
