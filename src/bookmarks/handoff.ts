import { useEffect, useState } from "react";
import { toast } from "sonner";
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
        if (batch.some((item) => item.kind === "invalid")) toast.error("That bookmark link is invalid.");
        const received = batch.flatMap((item) => item.kind === "open" ? [item.url] : []);
        if (received.length) setUrls((current) => Array.from(new Set([...current, ...received])).slice(0, 16));
      },
      () => toast.error("Relay couldn’t read the bookmark link."),
    );
  }, []);

  return { url: urls[0], close: () => setUrls((current) => current.slice(1)) };
}
