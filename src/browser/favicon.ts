import type { BrowserTabInfo } from "../api";

// The interface accepts only PNG bytes produced by the browser backend, not
// a remote URL or arbitrary srcset candidate supplied by the website.
export const localPng = (src?: string | null): src is string =>
  !!src && src.length <= 90_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src);

export function faviconSources(page?: Pick<BrowserTabInfo, "favicon" | "faviconVariants"> | null, dpr = 1) {
  const src = page?.favicon;
  if (!localPng(src)) return null;
  const variant = page?.faviconVariants;
  // Native srcset heuristics are designed to save network bandwidth and may
  // select the 1x image on fractional-DPI displays. These are already local
  // bytes; prefer the sharp source unless the native frame exactly fits.
  const exactNative = variant && localPng(variant.native) &&
    Number.isInteger(variant.nativeSize) && Number.isInteger(variant.originalSize) &&
    variant.nativeSize >= 16 && variant.originalSize > variant.nativeSize && variant.originalSize <= 256 &&
    variant.nativeSize === Math.ceil(16 * dpr);
  return { src: exactNative ? variant.native : src };
}
