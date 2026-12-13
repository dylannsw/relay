// TEMPORARY: usage meter placement mockups, switched by `?usage=composer|header|sidebar` (add
// `&near` for the near-the-limit look). Delete once a placement is picked.
import { IconGauge } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const q = new URLSearchParams(location.search);
export const usageMock = q.get("usage");
const near = q.has("near");

const WINDOWS = near
  ? [
      { id: "session", label: "Session", long: "5-hour limit", used: 86, resets: "Resets 3:40 pm (in 52m)" },
      { id: "week", label: "Week", long: "Weekly limit", used: 61, resets: "Resets Mon 9:00 am" },
    ]
  : [
      { id: "session", label: "Session", long: "5-hour limit", used: 42, resets: "Resets 3:40 pm (in 2h 13m)" },
      { id: "week", label: "Week", long: "Weekly limit", used: 18, resets: "Resets Mon 9:00 am" },
    ];

const tone = (used: number) => (used >= 100 ? "bg-destructive" : used >= 80 ? "bg-star" : "bg-primary");
const text = (used: number) => (used >= 100 ? "text-destructive" : used >= 80 ? "text-star" : "");

function Bar({ used, className }: { used: number; className?: string }) {
  return (
    <span className={cn("relative block h-1.5 overflow-hidden rounded-full bg-foreground/10", className)}>
      <span className={cn("absolute inset-y-0 left-0 rounded-full", tone(used))} style={{ width: `${Math.min(used, 100)}%` }} />
    </span>
  );
}

/** The full reading: both windows, their bars and reset times. */
function Details() {
  return (
    <div className="flex flex-col gap-3">
      {WINDOWS.map((w) => (
        <div key={w.id}>
          <div className="mb-1.5 flex items-baseline justify-between text-sm">
            <span>{w.long}</span>
            <span className={cn("font-medium tabular-nums", text(w.used))}>{w.used}%</span>
          </div>
          <Bar used={w.used} />
          <p className="mt-1 text-xs text-muted-foreground">{w.resets}</p>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">Claude Pro · updated after each reply</p>
    </div>
  );
}

/** A: in the composer's options row, left of the model menu. Two short bars and the session %. */
export function UsageComposer() {
  const s = WINDOWS[0];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="ml-auto text-muted-foreground" aria-label="Usage limits">
          <span className="flex w-7 flex-col gap-0.75">
            {WINDOWS.map((w) => (
              <Bar key={w.id} used={w.used} className="h-1" />
            ))}
          </span>
          <span className={cn("tabular-nums", text(s.used))}>{s.used}%</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-64 p-3">
        <Details />
      </PopoverContent>
    </Popover>
  );
}

/** B: in the page header, left of the session's ⋯ menu. Both windows spelled out. */
export function UsageHeader() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="ml-auto flex items-center gap-4 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
          {WINDOWS.map((w) => (
            <span key={w.id} className="flex items-center gap-2">
              {w.label}
              <Bar used={w.used} className="w-14" />
              <span className={cn("tabular-nums text-foreground", text(w.used))}>{w.used}%</span>
            </span>
          ))}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-64 p-3">
        <Details />
      </PopoverContent>
    </Popover>
  );
}

/** C: at the foot of the sidebar in Code mode, above Settings. */
export function UsageSidebar() {
  return (
    <div className="mx-1 mb-1 flex flex-col gap-2 rounded-lg border bg-sidebar-accent/40 px-2.5 py-2">
      <p className="flex items-center gap-1.5 text-xs font-medium text-sidebar-foreground/70">
        <IconGauge className="size-3.5" />
        Usage
      </p>
      {WINDOWS.map((w) => (
        <div key={w.id} className="text-xs">
          <div className="mb-1 flex justify-between text-sidebar-foreground/70">
            <span>{w.label}</span>
            <span className={cn("tabular-nums text-sidebar-foreground", text(w.used))}>{w.used}%</span>
          </div>
          <Bar used={w.used} />
        </div>
      ))}
      <p className="text-[11px] text-sidebar-foreground/50">Session resets in 2h 13m</p>
    </div>
  );
}
