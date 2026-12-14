// A file that isn't a picture, as a rounded square: its icon, the extension in capitals and its
// name on one line. In the composer (with a remove button as the child) and in sent messages.

import type { ReactNode } from "react";
import { IconFile } from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import { fileParts } from "./attach";

export function FileTile({ path, className, children }: { path: string; className?: string; children?: ReactNode }) {
  const { name, ext } = fileParts(path);
  return (
    <div title={path} className={cn("relative flex flex-col items-center justify-center gap-1 rounded-md corner-smooth border bg-muted px-2 dark:bg-background", className)}>
      <IconFile className="size-9 text-muted-foreground" stroke={1.5} />
      {ext && <span className="text-xs font-medium text-foreground">{ext}</span>}
      <span className="w-full truncate text-center text-xs text-muted-foreground">{name}</span>
      {children}
    </div>
  );
}
