import { useEffect, useRef, useState } from "react";

/**
 * The loading glow along the bottom of the docked address bar, as Zen's (Zia's) has it: a thin line with a
 * soft glow at its head that runs from left to right while a page loads, and finishes the run when the page
 * is done. Its look is in styles.css ([data-loading-glow]); this drives its position (--load-p, 0 to 1).
 *
 * WebView2 reports no load progress, so the run is an estimate, as in Zia without real progress: it starts
 * at 2% and heads for 25%, creeping towards 90% (6% of what's left every 250ms) while the page loads; at the
 * end it hurries to 100% and fades out 150ms later.
 */
export function LoadingGlow({ loading }: { loading: boolean }) {
  const glow = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);
  const run = useRef({ shown: 0, target: 0, active: false, finishing: false, frame: 0, estimate: 0, hide: 0, visible: false });

  const draw = () => glow.current?.style.setProperty("--load-p", run.current.shown.toFixed(4));
  const step = () => {
    const r = run.current;
    r.frame = 0;
    const diff = r.target - r.shown;
    const next = r.shown + (Math.abs(diff) < 0.001 ? diff : diff * (r.finishing ? 0.3 : 0.12));
    r.shown = Math.max(r.shown, next);
    draw();
    if (r.finishing && r.shown >= 0.999) {
      r.finishing = false;
      r.hide = window.setTimeout(() => { r.visible = false; setOn(false); }, 150);
      return;
    }
    if (r.active || r.finishing) r.frame = requestAnimationFrame(step);
  };
  const go = () => { if (!run.current.frame) run.current.frame = requestAnimationFrame(step); };

  useEffect(() => {
    const r = run.current;
    if (loading) {
      clearInterval(r.estimate);
      clearTimeout(r.hide);
      r.active = true;
      r.finishing = false;
      if (!r.visible) {
        r.visible = true;
        r.shown = 0.02;
        r.target = 0.25;
        draw();
        setOn(true);
      } else {
        r.target = Math.max(r.target, r.shown);
      }
      r.estimate = window.setInterval(() => {
        if (r.target < 0.9) r.target += (0.9 - r.target) * 0.06;
      }, 250);
      go();
    } else if (r.active) {
      clearInterval(r.estimate);
      r.active = false;
      r.finishing = true;
      r.target = 1;
      go();
    }
  }, [loading]);

  // Unmounting (and React's development double mount) leaves nothing running or half-done: the run starts
  // over from the `loading` effect, which has nothing to restart a stale frame handle.
  useEffect(() => () => {
    const r = run.current;
    cancelAnimationFrame(r.frame);
    clearInterval(r.estimate);
    clearTimeout(r.hide);
    Object.assign(r, { shown: 0, target: 0, active: false, finishing: false, frame: 0, estimate: 0, hide: 0, visible: false });
  }, []);

  return <span ref={glow} aria-hidden data-loading-glow={on ? "on" : ""} className="rounded-lg" />;
}
