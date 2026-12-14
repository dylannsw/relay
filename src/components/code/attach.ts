import { convertFileSrc } from "@tauri-apps/api/core";

const picture = /\.(png|jpe?g|gif|webp)$/i;

/** One path as the Claude app writes it into the message box. */
export const pathRef = (p: string) => `@"${p}"`;

/** What goes to the agent: the typed text, then each attached file as an @path. */
export const withFiles = (text: string, paths: string[]) => [text, ...paths.map(pathRef)].filter(Boolean).join(" ");

/** The file's name and its extension in capitals, for its tile. */
export const fileParts = (p: string) => {
  const name = p.split(/[\\/]/).pop() || p;
  const dot = name.lastIndexOf(".");
  return { name, ext: dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "" };
};

const dataUrl = (b: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(r.error);
    r.readAsDataURL(b);
  });

/**
 * Files chosen or dropped as paths. Pictures become attached thumbnails when they can be read;
 * everything else (a video, a PDF, a log), and any picture that can't be, goes in as an @path the
 * agent opens itself, as in the Claude app.
 */
export async function sortPaths(paths: string[]): Promise<{ pics: string[]; refs: string[] }> {
  const pics: string[] = [];
  const refs: string[] = [];
  for (const p of paths) {
    if (picture.test(p)) {
      try {
        pics.push(await dataUrl(await (await fetch(convertFileSrc(p))).blob()));
        continue;
      } catch {
        /* falls through to a path */
      }
    }
    refs.push(p);
  }
  return { pics, refs };
}

/**
 * A sent message split into its text and the files it carries as @"path" (as the composer writes
 * them, and the Claude app does), so they can show as tiles instead of as paths.
 */
export function splitFileRefs(text: string): { text: string; files: string[] } {
  const files: string[] = [];
  const rest = text.replace(/@"((?:[a-zA-Z]:[\\/]|[\\/])[^"\r\n]+)"/g, (_, p: string) => {
    files.push(p);
    return " ";
  });
  return files.length ? { text: rest.replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim(), files } : { text, files };
}
