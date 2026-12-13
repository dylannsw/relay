import {
  IconBraces,
  IconBrandCss3,
  IconBrandGolang,
  IconBrandHtml5,
  IconBrandJavascript,
  IconBrandPython,
  IconBrandReact,
  IconBrandRust,
  IconBrandTypescript,
  IconBrandVue,
  IconCode,
  IconDatabase,
  IconMarkdown,
  IconPhoto,
  IconSettings,
  IconTerminal2,
  type Icon,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";

/** A file type's icon and colour, by extension, as the Claude app marks files in its diff view. */
const TYPES: [string[], Icon, string][] = [
  [["ts", "mts", "cts"], IconBrandTypescript, "text-blue-500"],
  [["tsx", "jsx"], IconBrandReact, "text-sky-500"],
  [["js", "mjs", "cjs"], IconBrandJavascript, "text-yellow-500"],
  [["css", "scss", "sass", "less"], IconBrandCss3, "text-violet-500"],
  [["html", "htm"], IconBrandHtml5, "text-orange-500"],
  [["json", "jsonc", "json5"], IconBraces, "text-amber-500"],
  [["md", "mdx"], IconMarkdown, "text-green-600"],
  [["rs"], IconBrandRust, "text-orange-600"],
  [["py"], IconBrandPython, "text-blue-400"],
  [["go"], IconBrandGolang, "text-cyan-500"],
  [["vue"], IconBrandVue, "text-emerald-500"],
  [["sql", "db", "sqlite"], IconDatabase, "text-slate-500"],
  [["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "bmp"], IconPhoto, "text-pink-500"],
  [["sh", "bash", "zsh", "ps1", "bat", "cmd"], IconTerminal2, "text-muted-foreground"],
  [["toml", "yaml", "yml", "ini", "conf", "env"], IconSettings, "text-muted-foreground"],
];
const BY_EXT = new Map(TYPES.flatMap(([exts, I, color]) => exts.map((e) => [e, { I, color }] as const)));

/** A file's icon from its extension; a type it doesn't know gets the plain code icon. */
export function FileIcon({ path, className }: { path: string; className?: string }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const t = BY_EXT.get(ext);
  const I = t?.I ?? IconCode;
  return <I aria-hidden className={cn("size-4 shrink-0", t?.color ?? "text-muted-foreground", className)} />;
}
