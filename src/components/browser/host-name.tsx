import { cn } from "@/lib/utils";

/**
 * A site's host on one line. Too long, it loses its start, never its end: the end says whose site it is
 * ("accounts.google.com.evil.example" is evil.example's).
 */
export const HostName = ({ host, className }: { host: string; className?: string }) => (
  <bdi dir="rtl" className={cn("block min-w-0 truncate text-left", className)}>
    <bdi dir="ltr">{host}</bdi>
  </bdi>
);
