// Saving a picture on a web page to Bookmarks, from its right-click menu. It opens Add bookmark, so the board is
// picked as usual.

import { openBookmarkDialog } from "@/bookmarks/ui";

/** A post on a site Relay saves its own way (full-size media, video, the post's text). */
const POST = [
  /^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\/[^/]+\/status\/\d+/i,
  /^https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/[^/]+/i,
  /^https?:\/\/(www\.)?threads\.(net|com)\/@[^/]+\/post\/[^/]+/i,
  /^https?:\/\/([a-z]{2,3}\.|www\.)?pinterest\.[a-z.]+\/pin\/[^/]+/i,
  /^https?:\/\/(www\.|m\.)?youtube\.com\/(watch\?|shorts\/)/i,
  /^https?:\/\/youtu\.be\//i,
];
const isPost = (url: string) => POST.some((p) => p.test(url));

/**
 * A picture chosen with Save Image to Bookmarks. One that links to a post (a pin in Pinterest's grid,
 * a photo in X's timeline) saves that post, as pasting its link would; any other saves the picture
 * itself, full size, with the page's link.
 */
export function saveImage({ image, page, link }: { image: string; page: string; link: string | null }) {
  if (link && isPost(link)) openBookmarkDialog({ kind: "add", url: link });
  else openBookmarkDialog({ kind: "add", url: page, image });
}
