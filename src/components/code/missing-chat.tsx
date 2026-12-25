import { useState } from "react";
import { IconTrash } from "@tabler/icons-react";
import { toast } from "sonner";
import { errorText } from "@/api";
import { deleteSession } from "@/agent/store";
import type { AgentProvider, AgentSession } from "@/agent/types";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FlapBoard } from "./flap-board";

/** Where each agent's chats are imported from, and so deleted. */
const APP: Record<AgentProvider, string> = { claude: "Claude", codex: "Codex", gemini: "Antigravity" };

/**
 * An imported chat its own app has deleted. Relay only ever reads that app's copy, so there's nothing
 * to show and nothing to reply to: this stands in for the messages and the composer.
 */
export function MissingChat({ session }: { session: AgentSession }) {
  const [busy, setBusy] = useState(false);
  // Straight away, with no dialog: only the entry in Relay's list is left to lose.
  const remove = () => {
    setBusy(true);
    deleteSession(session.id, true).catch((e) => {
      toast.error(errorText(e));
      setBusy(false);
    });
  };
  return (
    <Empty>
      <EmptyHeader className="w-full max-w-120">
        {/* Smaller in a short window, so the button under it always fits. */}
        <EmptyMedia variant="illustration" className="w-[min(100%,66vh)]">
          <FlapBoard />
        </EmptyMedia>
        <EmptyTitle>Session deleted</EmptyTitle>
        <EmptyDescription className="max-w-sm">This session was deleted in {APP[session.provider]}, it can no longer be shown or continued in Relay.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="destructive" disabled={busy} onClick={remove}>
          <IconTrash />
          Remove
        </Button>
      </EmptyContent>
    </Empty>
  );
}
