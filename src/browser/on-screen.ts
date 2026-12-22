/**
 * Resolves once `img` has really been shown, or after `limit` ms. Counting animation frames isn't enough: they
 * keep coming while the graphics process is still drawing the first one, which takes about 0.2s when it has gone cold
 * (Relay in the background a while), and an animation started then has mostly run before any of it is seen.
 * The image needs an `elementtiming` attribute from before it's first painted.
 */
export function onScreen(img: HTMLImageElement, limit: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new PerformanceObserver((list) => {
      if (list.getEntries().some((entry) => (entry as PerformanceEntry & { element: Element | null }).element === img)) done();
    });
    const timer = setTimeout(done, limit);
    observer.observe({ type: "element", buffered: true });
  });
}
