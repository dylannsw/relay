import { useState } from "react";
import { IconTrash } from "@tabler/icons-react";
import { toast } from "sonner";
import { errorText } from "@/api";
import { deleteSession } from "@/agent/store";
import { AGENTS } from "@/agent/model-pick";
import type { AgentSession } from "@/agent/types";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FlapBoard } from "./flap-board";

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
      <EmptyHeader>
        <EmptyMedia variant="illustration">
          <FlapBoard />
        </EmptyMedia>
        <EmptyTitle>Session deleted</EmptyTitle>
        <EmptyDescription>This session was deleted in {AGENTS[session.provider].app}, it can no longer be shown or continued in Relay.</EmptyDescription>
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
