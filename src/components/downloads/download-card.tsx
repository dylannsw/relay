import { useEffect, useState } from "react";
import { IconFile, IconShieldX, IconX } from "@tabler/icons-react";
import type { BrowserDownload } from "@/api";
import { bytes, clockTime } from "@/format";
import { cn } from "@/lib/utils";
import { dismissDownload, useDownloads } from "@/downloads/store";
import { setLibrary, useLibrary } from "@/library/store";

const SETTLED_MS = 10000;

function detail(row: BrowserDownload) {
  // The card is narrow: a percentage says more than two sizes would fit.
  const progress = row.total > 0 ? Math.min(100, Math.round((row.received / row.total) * 100)) + "%" : bytes(row.received);
  if (row.status === "active") return [progress, row.speed > 0 && bytes(row.speed) + "/s"].filter(Boolean).join(" — ");
  if (row.status === "paused") return "Paused — " + progress;
  const what = row.status === "completed" ? bytes(row.received)
    : row.status === "blocked" ? "Blocked by Windows security"
    : row.status === "failed" ? "Interrupted" : "Canceled";
  return [what, row.host, clockTime(row.started)].filter(Boolean).join(" — ");
}

/**
 * The latest download at the foot of the sidebar, as Zen shows it: the file, then its size, where it came
 * from and when. A download in progress shows how far it is. Clicking opens the Library's Downloads, and
 * the card leaves ten seconds after the download settles (not while the pointer is on it).
 */
export function DownloadCard() {
  const { latest: row } = useDownloads();
  const { open, tab } = useLibrary();
  const [hover, setHover] = useState(false);
  const live = row?.status === "active" || row?.status === "paused";
  const seenInLibrary = open && tab === "downloads";

  useEffect(() => {
    if (!row || live || hover) return;
    const timer = setTimeout(dismissDownload, SETTLED_MS);
    return () => clearTimeout(timer);
  }, [row, live, hover]);
  useEffect(() => {
    if (seenInLibrary && row && !live) dismissDownload();
  }, [seenInLibrary, row, live]);

  if (!row) return null;
  const percent = row.total > 0 ? Math.min(100, Math.round((row.received / row.total) * 100)) : undefined;
  return (
    <div
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      className="group/card animate-in fade-in slide-in-from-bottom-2 relative mx-2 mb-1 duration-300 ease-(--ease-out-soft) motion-reduce:animate-none"
    >
      <button
        type="button"
        onClick={() => setLibrary(true, "downloads")}
        title={row.name}
        className="corner-smooth smooth-shadow-ring-xs flex w-full min-w-0 items-center gap-2.5 rounded-[10px] bg-background py-2 pr-8 pl-2.5 text-left dark:bg-input/40"
      >
        {row.status === "active" || row.status === "paused" ? (
          <svg viewBox="0 0 24 24" role="progressbar" aria-label={row.name} aria-valuenow={percent}
            className={cn("size-5 shrink-0 -rotate-90", row.status === "active" ? "text-(--brand)" : "text-muted-foreground", row.status === "active" && percent === undefined && "motion-safe:animate-spin")}>
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".2" />
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${percent ?? 28} 100`} />
          </svg>
        ) : row.status === "blocked" ? <IconShieldX className="size-5 shrink-0 text-destructive" />
          : <IconFile className="size-5 shrink-0 text-muted-foreground" />}
        <span className="flex min-w-0 flex-1 flex-col">
          <bdi className="w-full truncate text-sm font-medium">{row.name}</bdi>
          <span className="w-full truncate text-xs text-muted-foreground">{detail(row)}</span>
        </span>
      </button>
      {!live && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismissDownload}
          className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-tint-hover group-focus-within/card:opacity-100 group-hover/card:opacity-100"
        >
          <IconX className="size-4" />
        </button>
      )}
    </div>
  );
}
