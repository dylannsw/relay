// Relay as Windows' default browser: links opened in other apps, and whether Relay is the default.

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, isTauri } from "@/api";
import { drainQueue } from "@/lib/drain-queue";
import type { DefaultBrowser } from "@/types";
import { openTab, showBrowser } from "./store";

/** Opens links from other apps in tabs, the last one in front. `onOpen` first clears what would cover the page. */
export function useWebLinks(onOpen: () => void) {
  const opening = useRef(onOpen);
  opening.current = onOpen;

  useEffect(() => {
    if (!isTauri) return;
    return drainQueue(
      api.takeWebLinks,
      api.onWebLinkQueued,
      (batch) => {
        if (batch.some((link) => link.kind === "invalid")) toast.error("Relay can’t open that web address.");
        const urls = batch.flatMap((link) => (link.kind === "open" ? [link.url] : []));
        if (!urls.length) return;
        opening.current();
        showBrowser();
        for (const url of urls) void openTab(url);
      },
      () => toast.error("Relay couldn’t read a link from another app."),
    );
  }, []);
}

/** Kept between visits to Settings, so its row doesn't change as it opens. */
let last: DefaultBrowser | undefined;

/** Checked again each time Relay's window comes to the front: the choice is made in Windows Settings. */
export function useDefaultBrowser(): DefaultBrowser | undefined {
  const [status, setStatus] = useState(last);
  useEffect(() => {
    let active = true;
    const check = () =>
      void api.defaultBrowser().then((now) => {
        last = now;
        if (active) setStatus(now);
      }, () => {});
    check();
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
    };
  }, []);
  return status;
}
