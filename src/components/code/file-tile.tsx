// A file that isn't a picture, as a rounded square: its icon at the top, the extension and its name
// at the bottom (the name on up to two lines), all 12px in from the edges. In the composer (with a remove button as the child)
// and in sent messages.

import type { ComponentType, ReactNode } from "react";
import {
  IconFile,
  IconFileCode,
  IconFileDatabase,
  IconFileMusic,
  IconFileTypeBmp,
  IconFileTypeCss,
  IconFileTypeCsv,
  IconFileTypeDoc,
  IconFileTypeDocx,
  IconFileTypeHtml,
  IconFileTypeJpg,
  IconFileTypeJs,
  IconFileTypeJsx,
  IconFileTypePdf,
  IconFileTypePhp,
  IconFileTypePng,
  IconFileTypePpt,
  IconFileTypeRs,
  IconFileTypeSql,
  IconFileTypeSvg,
  IconFileTypeTs,
  IconFileTypeTsx,
  IconFileTypeTxt,
  IconFileTypeVue,
  IconFileTypeXls,
  IconFileTypeXml,
  IconFileTypeZip,
  IconFileTypography,
  IconFileZip,
  IconJson,
  IconMarkdown,
  IconMovie,
  IconPhoto,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import { fileParts } from "./attach";
import { Tip } from "@/components/tip";

type Icon = ComponentType<{ className?: string; stroke?: number }>;

/** Tabler has an icon of its own for these extensions... */
const exact: Record<string, Icon> = {
  pdf: IconFileTypePdf, doc: IconFileTypeDoc, docx: IconFileTypeDocx,
  xls: IconFileTypeXls, xlsx: IconFileTypeXls, xlsm: IconFileTypeXls, csv: IconFileTypeCsv,
  ppt: IconFileTypePpt, pptx: IconFileTypePpt, txt: IconFileTypeTxt,
  zip: IconFileTypeZip, xml: IconFileTypeXml, sql: IconFileTypeSql,
  js: IconFileTypeJs, mjs: IconFileTypeJs, cjs: IconFileTypeJs, jsx: IconFileTypeJsx,
  ts: IconFileTypeTs, tsx: IconFileTypeTsx, css: IconFileTypeCss, html: IconFileTypeHtml, htm: IconFileTypeHtml,
  php: IconFileTypePhp, vue: IconFileTypeVue, rs: IconFileTypeRs,
  png: IconFileTypePng, jpg: IconFileTypeJpg, jpeg: IconFileTypeJpg, bmp: IconFileTypeBmp, svg: IconFileTypeSvg,
  json: IconJson, md: IconMarkdown, markdown: IconMarkdown,
};

/** ...and these share one for their kind of file; anything else gets the plain file icon. */
const kinds: [Icon, string[]][] = [
  [IconPhoto, ["gif", "webp", "heic", "heif", "avif", "tif", "tiff", "ico", "raw"]],
  [IconMovie, ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "flv", "mpg", "mpeg"]],
  [IconFileMusic, ["mp3", "wav", "flac", "m4a", "ogg", "aac", "opus", "wma"]],
  [IconFileZip, ["rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso"]],
  [IconFileTypography, ["ttf", "otf", "woff", "woff2"]],
  [IconFileDatabase, ["db", "sqlite", "sqlite3", "mdb", "parquet"]],
  [
    IconFileCode,
    ["py", "go", "java", "kt", "c", "h", "cpp", "hpp", "cs", "rb", "swift", "sh", "bash", "ps1", "bat", "lua", "dart", "scss", "sass", "less", "yaml", "yml", "toml", "ini", "env", "lock"],
  ],
];
const byKind = new Map(kinds.flatMap(([icon, exts]) => exts.map((e) => [e, icon] as const)));

export const fileIcon = (ext: string): Icon => exact[ext.toLowerCase()] ?? byKind.get(ext.toLowerCase()) ?? IconFile;

export function FileTile({ path, className, children }: { path: string; className?: string; children?: ReactNode }) {
  const { name, ext } = fileParts(path);
  const Icon = fileIcon(ext);
  return (
    <Tip label={path}>
      <div className={cn("relative flex flex-col items-start justify-between rounded-md corner-smooth border bg-muted p-3 dark:bg-background", className)}>
        {/* The glyph sits a few px inside its 24px box; pulled out so its edges line up with the text and the 12px padding. */}
        <Icon className="-mt-1 -ml-1.5 size-9 text-muted-foreground" stroke={1.5} />
        <div className="w-full min-w-0">
          {ext && <div className="text-xs font-medium text-foreground">{ext}</div>}
          <div className="line-clamp-2 break-all text-xs text-muted-foreground">{name}</div>
        </div>
        {children}
      </div>
    </Tip>
  );
}
