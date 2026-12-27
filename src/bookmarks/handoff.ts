import { useEffect, useState } from "react";
import { toastError } from "@/lib/toast-error";
import { api, isTauri } from "@/api";
import { drainQueue } from "@/lib/drain-queue";

export function useBookmarkHandoffs() {
  const [urls, setUrls] = useState<string[]>([]);

  useEffect(() => {
    if (!isTauri) return;
    return drainQueue(
      api.takeBookmarkHandoffs,
      api.onBookmarkHandoffQueued,
      (batch) => {
        if (batch.some((item) => item.kind === "invalid")) toastError("Invalid bookmark link.");
        const received = batch.flatMap((item) => item.kind === "open" ? [item.url] : []);
        if (received.length) setUrls((current) => Array.from(new Set([...current, ...received])).slice(0, 16));
      },
      () => toastError("Couldn't read the bookmark link."),
    );
  }, []);

  return { url: urls[0], close: () => setUrls((current) => current.slice(1)) };
}
