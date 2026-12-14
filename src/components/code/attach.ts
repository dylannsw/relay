import { convertFileSrc } from "@tauri-apps/api/core";

const picture = /\.(png|jpe?g|gif|webp)$/i;

/** One path as the Claude app writes it into the message box. */
export const pathRef = (p: string) => `@"${p}"`;

/** Adds refs to the end of what's typed, with a space after so typing carries on. */
export const withRefs = (text: string, paths: string[]) => {
  const refs = paths.map(pathRef).join(" ");
  return text && !/\s$/.test(text) ? `${text} ${refs} ` : `${text}${refs} `;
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
