import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { labelIcon } from "@/components/app-sidebar";
import type { Account } from "@/types";
import { Tip } from "@/components/tip";

/** The account a message belongs to, as a chip tinted with the account's color. */
export function AccountChip({ account, className }: { account: Account; className?: string }) {
  const Icon = labelIcon(account.label);
  return (
    <Tip label={`${account.label} · ${account.email}`}>
      <Badge
        variant="tint"
        className={cn("justify-start", className)}
        style={{ "--chip": account.color } as CSSProperties}
      >
        <Icon />
        <span className="truncate">{account.email}</span>
      </Badge>
    </Tip>
  );
}
