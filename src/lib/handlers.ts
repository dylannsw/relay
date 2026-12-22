import { useRef, useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handlers = Record<string, (...args: any[]) => any>;

/**
 * The same functions on every render, each calling the latest version of itself, so a memoised component
 * they're passed to redraws only when something it shows changes. For events only: not to be called while
 * rendering. The names must stay the same between renders.
 */
export function useHandlers<T extends Handlers>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  const [stable] = useState(
    () => Object.fromEntries(Object.keys(handlers).map((name) => [name, (...args: unknown[]) => latest.current[name]!(...args)])) as T,
  );
  return stable;
}
