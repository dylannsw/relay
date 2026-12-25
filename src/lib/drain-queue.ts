/**
 * Takes what Relay's backend has queued for the interface (`take`): what is waiting now, and more each time it
 * signals (`onQueued`). Returns how to stop.
 */
export function drainQueue<T>(
  take: () => Promise<T[]>,
  onQueued: (signalled: () => void) => Promise<() => void>,
  handle: (batch: T[]) => void,
  failed: () => void,
): () => void {
  let active = true;
  let draining = false;
  let signalled = false;

  async function drain() {
    if (!active) return;
    signalled = true;
    if (draining) return;
    draining = true;
    try {
      do {
        signalled = false;
        const batch = await take();
        if (!active) return;
        if (batch.length) handle(batch);
      } while (signalled && active);
    } catch {
      if (active) failed();
    } finally {
      draining = false;
    }
  }

  // Subscribe first so launches between startup and the initial drain aren't lost.
  const listening = onQueued(() => void drain());
  void listening.then(() => drain(), () => drain());
  return () => {
    active = false;
    void listening.then((unlisten) => unlisten(), () => {});
  };
}
