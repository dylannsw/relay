// Import: your chats in the Claude app, Codex and Antigravity, to continue one in Relay. Relay keeps its own
// sessions apart from theirs (as T3 Code does); an imported chat lands in the folder it ran in,
// since Claude can only continue a chat there, and keeps writing to the same conversation.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { importSession } from "@/agent/store";
import type { AgentImportable } from "@/agent/types";
import { ProviderIcon } from "@/agent/provider-icon";
import { AGENTS } from "@/agent/model-pick";
import { Command, CommandDialog, CommandEmpty, CommandItem, CommandList } from "@/components/ui/command";
import { MenuHoverPill } from "@/components/ui/menu-hover-pill";
import { SearchField } from "@/components/search-field";
import { Spinner } from "@/components/ui/spinner";
import { ago } from "./ago";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [list, setList] = useState<AgentImportable[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  // Read fresh each time it opens: new chats may have started in the other apps.
  useEffect(() => {
    if (!open) return;
    setList(null);
    setQuery("");
    api.agent.importable().then(setList).catch((e) => toast.error(errorText(e)));
  }, [open]);

  const pick = async (c: AgentImportable) => {
    if (busy) return;
    setBusy(c.id);
    try {
      await importSession(c.id);
      onOpenChange(false);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  // Every word typed must appear in the title, folder or app (cmdk's fuzzy match finds too much).
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list?.filter((c) => {
    const text = `${c.title} ${folderName(c.folder)} ${c.provider} ${AGENTS[c.provider].name}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  // The highlighted row stays put while it still shows; once searching hides it, the first match takes it.
  const current = shown?.some((c) => c.id === highlight) ? highlight : (shown?.[0]?.id ?? "");

  return (
    // Dialogs wear the menus' frosted glass by default. 14px corners (CommandDialog forces rounded-xl): field and rows sit 8px in at rounded-md (6px), concentric.
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Import a Chat"
      description="Continue a chat from the Claude app, Codex or Antigravity in Relay."
      className="rounded-[14px]! sm:max-w-xl"
    >
      <Command shouldFilter={false} value={current} onValueChange={setHighlight} className="rounded-none! bg-transparent p-0">
        <div className="p-2 pb-0">
          <SearchField size="lg" value={query} onValueChange={setQuery} placeholder="Search chats from the Claude app, Codex and Antigravity…" autoFocus />
        </div>
        {/* Rows 4px apart, as in the sidebar, under its sliding hover pill. */}
        <CommandList className="max-h-[26rem] scroll-py-2 p-2 **:[[cmdk-list-sizer]]:relative **:[[cmdk-list-sizer]]:isolate **:[[cmdk-list-sizer]]:flex **:[[cmdk-list-sizer]]:flex-col **:[[cmdk-list-sizer]]:gap-1">
          {!shown ? (
            <div className="flex justify-center py-6">
              <Spinner className="text-muted-foreground" />
            </div>
          ) : (
            <>
              <MenuHoverPill list="command" />
              <CommandEmpty>{list?.length ? "No chats found." : "No chats to import."}</CommandEmpty>
              {shown.map((c) => (
                <CommandItem key={c.id} value={c.id} onSelect={() => void pick(c)} className="gap-2.5 rounded-md! px-2.5 [&>.tabler-icon-check]:hidden" title={c.folder}>
                  <ProviderIcon provider={AGENTS[c.provider].maker} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{c.title || "Untitled"}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {AGENTS[c.provider].name} · {folderName(c.folder)}
                    </span>
                  </span>
                  <span className="ml-auto shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                    {busy === c.id ? <Spinner className="size-3.5" /> : ago(c.updatedAt)}
                  </span>
                </CommandItem>
              ))}
            </>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
