// One line about an update (up to date, available, failed): Settings > Updates and Settings > Code > Providers.

import { cn } from "@/lib/utils";

export function UpdateLine({ icon, detail, muted, children }: {
  icon?: React.ReactNode;
  detail?: string | null;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3 [&>svg]:mt-px [&>svg]:size-5 [&>svg]:shrink-0">
      {icon}
      <div className="min-w-0">
        <div className={cn("text-sm", muted ? "text-muted-foreground" : "font-medium")}>{children}</div>
        {detail && <div className="text-sm whitespace-pre-line text-muted-foreground">{detail}</div>}
      </div>
    </div>
  );
}
