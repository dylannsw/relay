// Import: your chats in the Claude app and Codex, to continue one in Relay. Relay keeps its own
// sessions apart from theirs (as T3 Code does); an imported chat lands in the folder it ran in,
// since Claude can only continue a chat there, and keeps writing to the same conversation.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { importSession } from "@/agent/store";
import type { AgentImportable } from "@/agent/types";
import { ProviderIcon } from "@/agent/provider-icon";
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Spinner } from "@/components/ui/spinner";
import { ago } from "./ago";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [list, setList] = useState<AgentImportable[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Read fresh each time it opens: new chats may have started in either app.
  useEffect(() => {
    if (!open) return;
    setList(null);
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

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Import a Chat" description="Continue a chat from the Claude app or Codex in Relay.">
      <Command>
        <CommandInput placeholder="Search chats from the Claude app and Codex…" />
        <CommandList className="max-h-96">
          {!list ? (
            <div className="flex justify-center py-6">
              <Spinner className="text-muted-foreground" />
            </div>
          ) : (
            <>
              <CommandEmpty>No chats to import.</CommandEmpty>
              {list.map((c) => (
                <CommandItem key={c.id} value={`${c.title} ${folderName(c.folder)} ${c.id}`} onSelect={() => void pick(c)} className="gap-2.5" title={c.folder}>
                  <ProviderIcon provider={c.provider === "codex" ? "openai" : "anthropic"} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{c.title || "Untitled"}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.provider === "codex" ? "Codex" : "Claude"} · {folderName(c.folder)}
                    </span>
                  </span>
                  {busy === c.id ? <Spinner className="size-3.5 text-muted-foreground" /> : <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(c.updatedAt)}</span>}
                </CommandItem>
              ))}
            </>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
