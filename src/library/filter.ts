// What the Library's views and order are (library-dialog.tsx): history by when, downloads by kind of file.

import type { HistoryFilter } from "@/types";

/** A choice; none chosen (null) lists everything. */
export type Choice<T extends string> = { id: T; label: string };

export type When = "today" | "week" | "month";
export const WHEN: readonly Choice<When>[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "Last 7 Days" },
  { id: "month", label: "Last 30 Days" },
];

/** When that began (milliseconds since 1970), whole days counting today; null for all time. */
export function sinceOf(when: When | null, now = Date.now()): number | null {
  if (!when) return null;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  // By the calendar, not 24 hours at a time: a day the clocks change on is longer or shorter.
  day.setDate(day.getDate() - { today: 0, week: 6, month: 29 }[when]);
  return day.getTime();
}

export type Sort = HistoryFilter["sort"];
/**
 * What can be typed in History's search to order it, instead of by every visit, newest first. Enough of a name
 * to tell is enough: @most, @mostvisit.
 */
export type SortCommand = { name: string; sort: Sort; does: string };
export const SORT_COMMANDS: readonly SortCommand[] = [
  { name: "site", sort: "site", does: "Grouped by site" },
  { name: "mostvisited", sort: "visits", does: "Most visited first" },
  { name: "recent", sort: "lastVisited", does: "Each page once" },
];
/** Fewer letters than this are still being typed. */
const ENOUGH = 4;

/**
 * What a History search asks for: its words, and the order its last command sets. A command not yet finished is
 * left out of the words, so the list doesn't empty as it's typed; any other @word is one to look for.
 */
export function readSearch(text: string): { words: string; sort: Sort } {
  let sort: Sort = "date";
  const words = text.trim().split(/\s+/).filter((word) => {
    if (word[0] !== "@") return true;
    const name = word.slice(1).toLowerCase();
    const command = SORT_COMMANDS.find((x) => x.name.startsWith(name));
    if (command && name.length >= ENOUGH) sort = command.sort;
    return !command;
  });
  return { words: words.join(" "), sort };
}

/** The @word the caret is at the end of: where it starts, and its name so far. */
export function commandAt(text: string, caret: number): { start: number; name: string } | null {
  const m = /(?:^|\s)@(\S*)$/.exec(text.slice(0, caret));
  return m && { start: caret - m[1]!.length - 1, name: m[1]!.toLowerCase() };
}

export type FileKind = "images" | "video" | "audio" | "documents" | "archives" | "apps";
export const FILE_KINDS: readonly Choice<FileKind>[] = [
  { id: "images", label: "Images" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "documents", label: "Documents" },
  { id: "archives", label: "Archives" },
  { id: "apps", label: "Apps" },
];

const EXTENSIONS: Record<FileKind, string> = {
  images: "png jpg jpeg jfif gif webp avif svg bmp ico tif tiff heic heif psd ai raw",
  video: "mp4 m4v mov mkv webm avi wmv flv mpg mpeg 3gp ts",
  audio: "mp3 m4a aac wav flac ogg oga opus wma aiff mid midi",
  documents: "pdf doc docx odt rtf txt md csv tsv xls xlsx ods ppt pptx odp epub mobi html htm json xml ics",
  archives: "zip rar 7z tar gz tgz bz2 xz zst cab",
  apps: "exe msi msix msixbundle appx appxbundle appinstaller apk dmg pkg deb rpm jar iso",
};
const KIND_OF = new Map(Object.entries(EXTENSIONS).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind as FileKind] as const)));

/** The kind of file a name is of, by its extension; undefined for one that's none of them. */
export const fileKind = (name: string) => KIND_OF.get(/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "");
