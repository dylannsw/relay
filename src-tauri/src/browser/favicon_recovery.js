// Runs in the current tab's isolated renderer world, never Relay's UI. The
// only input is the exact browser-selected favicon URL, JSON encoded by Rust.
async (uri) => {
  const limit = 256 * 1024;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 4000);
  let objectURL, bitmap;
  try {
    // Use the browser's normal cache, cookies, CSP, CORS and network policies.
    // Do not follow redirects to a URL other than the selected favicon.
    const response = await fetch(uri, {
      mode: "cors", credentials: "same-origin", redirect: "error",
      cache: "default", referrerPolicy: "no-referrer", signal: abort.signal,
    });
    if (!response.ok || !response.body) return null;
    const type = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!type.startsWith("image/") && type !== "application/octet-stream") return null;
    const length = Number(response.headers.get("Content-Length"));
    if (length > limit) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const blob = new Blob(chunks, { type });
    const vector = type === "image/svg+xml";
    // Prefer the browser image decoder; SVG is drawn as an image, with scripts
    // and external resources disabled, and never handed to Relay as SVG markup.
    if (!vector) {
      try { bitmap = await createImageBitmap(blob); } catch { /* ICO, etc. */ }
    }
    let image = bitmap;
    if (!image) {
      objectURL = URL.createObjectURL(blob);
      image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        abort.signal.addEventListener("abort", reject, { once: true });
        if (abort.signal.aborted) reject(); else image.src = objectURL;
      });
    }
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    if (!w || !h || Math.max(w, h) > 1024) return null;
    const scale = vector ? 64 / Math.max(w, h) : Math.min(1, 64 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch { return null; }
  finally {
    clearTimeout(timer);
    abort.abort();
    if (bitmap) bitmap.close();
    if (objectURL) URL.revokeObjectURL(objectURL);
  }
}
