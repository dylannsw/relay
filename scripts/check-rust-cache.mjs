// Runs before `npm run app`. Warns when the Rust build cache (src-tauri/target) gets large.
// Cargo never cleans this folder itself. Clear it with `npm run clean:rust`.
// Measuring is slow on a big folder, so a result under the limit is reused for a day.
// Override the limit with RELAY_RUST_CACHE_WARN_GB. This script never stops the app from starting.
import { opendir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const target = join(import.meta.dirname, "..", "src-tauri", "target");
const stampFile = join(target, ".relay-cache-check.json");
const limitGb = Number(process.env.RELAY_RUST_CACHE_WARN_GB) || 15;
const DAY_MS = 24 * 60 * 60 * 1000;

async function folderSize(dir) {
  let total = 0;
  for await (const entry of await opendir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await folderSize(path);
    else if (entry.isFile()) total += (await stat(path)).size;
  }
  return total;
}

try {
  const last = JSON.parse(await readFile(stampFile, "utf8").catch(() => "null"));
  if (last && last.gb < limitGb && Date.now() - last.at < DAY_MS) process.exit(0);

  const gb = (await folderSize(target)) / 1024 ** 3;
  await writeFile(stampFile, JSON.stringify({ at: Date.now(), gb }));
  if (gb >= limitGb) {
    console.warn(
      `\n⚠ Rust build cache (src-tauri/target) is ${gb.toFixed(1)} GB.` +
        `\n  Run \`npm run clean:rust\` to clear it. The next build will take a few extra minutes.\n`,
    );
  }
} catch {
  // No target folder yet, or it couldn't be read: nothing to warn about.
}
