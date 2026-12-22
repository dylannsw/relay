import { lazy, memo, useState, type ComponentType } from "react";

/**
 * A page whose code loads on first use, or earlier with `preload()`. Once loaded it draws straight away:
 * React's own `lazy` always shows the empty fallback for a moment first, even when the code is already here.
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  const get = () => load().then((page) => (loaded = page));
  const Lazy = lazy(() => get().then((page) => ({ default: page }))) as unknown as ComponentType<P>;
  const Page = memo(function Page(props: P) {
    // Chosen once: changing it while the page is up would build the page again.
    const [Shown] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Shown {...props} />;
  });
  return Object.assign(Page, { preload: () => (loaded ? Promise.resolve() : get().then(() => {})) });
}

/** How long after starting the first page is loaded ahead, so it doesn't compete with the first screen. */
const PRELOAD_AFTER = 1500;

/** Loads pages ahead, one at a time and only while Relay is idle. Returns a function that stops it. */
export function preloadPages(pages: { preload: () => Promise<void> }[]): () => void {
  let stopped = false;
  const next = (i: number) => {
    if (stopped || i >= pages.length) return;
    requestIdleCallback(() => {
      // One that fails to load now is tried again when it's opened.
      if (!stopped) void pages[i]!.preload().catch(() => {}).then(() => next(i + 1));
    });
  };
  const timer = setTimeout(() => next(0), PRELOAD_AFTER);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
