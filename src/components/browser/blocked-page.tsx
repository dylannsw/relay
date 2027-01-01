// The warning in place of a page Relay blocked because its certificate can't be trusted. As in other browsers, the
// way to open it anyway is under Advanced, when there is one. The toolbar's reload tries it again.

import { useState } from "react";
import type { BrowserTabInfo } from "@/api";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { CycleArt } from "@/components/iso/cycle-art";
import { PADLOCK } from "@/components/iso/padlock";
import { pageLabel } from "@/browser/address";
import { closeTab, command } from "@/browser/store";
import { cn } from "@/lib/utils";
import { CertificateFields } from "./certificate-fields";

/** The whole host, wrapped and never cut short: its end is what says whose it is. */
const Host = ({ page, className = "text-foreground" }: { page: BrowserTabInfo; className?: string }) => (
  <bdi dir="ltr" className={cn("font-medium wrap-anywhere", className)}>{pageLabel(page.url, "").host}</bdi>
);

export function BlockedPage({ page, problem }: { page: BrowserTabInfo; problem: string }) {
  return (
    // Wider than other empty pages, as it has more to say.
    <Empty className="h-full" role="alert">
      <EmptyHeader className="group-has-data-[variant=illustration]/empty:max-w-lg">
        <EmptyMedia variant="illustration" className="max-w-120"><CycleArt cycle={PADLOCK} /></EmptyMedia>
        <EmptyTitle>This connection isn’t private</EmptyTitle>
        <EmptyDescription className="group-has-data-[variant=illustration]/empty:max-w-none group-has-data-[variant=illustration]/empty:text-sm/relaxed">
          <Host page={page} /> couldn’t prove it’s the real site, so Relay blocked it.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="mt-2 flex-row justify-center">
        {page.canGoBack
          ? <Button onClick={() => command("back", page.id)}>Go Back</Button>
          : <Button onClick={() => closeTab(page.id)}>Close Tab</Button>}
        <Advanced page={page} problem={problem} />
      </EmptyContent>
    </Empty>
  );
}

/** Why the page was blocked, its certificate, and the way to open it anyway. Worded as in Chrome and Edge. */
function Advanced({ page, problem }: { page: BrowserTabInfo; problem: string }) {
  const [certificate, setCertificate] = useState(false);
  return (
    <AlertDialog onOpenChange={(open) => { if (open) setCertificate(false); }}>
      <AlertDialogTrigger asChild><Button variant="outline">Advanced</Button></AlertDialogTrigger>
      <AlertDialogContent className="max-h-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{page.canProceed ? "Continue to this site?" : "This site can’t be opened"}</AlertDialogTitle>
          <AlertDialogDescription>
            This server could not prove that it is <Host page={page} className="text-destructive" />. This may be caused by a misconfiguration, or an attacker intercepting your connection to steal things like passwords, messages or credit cards. {problem}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col items-start gap-3">
          <Button variant="link" className="h-auto border-0 px-0" aria-expanded={certificate} onClick={() => setCertificate(!certificate)}>
            {certificate ? "Hide Certificate" : "View Certificate"}
          </Button>
          {certificate && <CertificateFields tab={page.id} />}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>{page.canProceed ? "Cancel" : "Close"}</AlertDialogCancel>
          {page.canProceed && (
            <AlertDialogAction variant="destructive" disabled={page.loading} onClick={() => command("proceed", page.id)}>Continue (unsafe)</AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
