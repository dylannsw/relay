// Sample git changes for the diff panel in the browser preview (`npm run dev`): a few files as
// they were at the last commit and as they are now, and the unified diff between them.

const pkgOld = {
  name: "relay",
  version: "2.3.0",
  private: true,
  type: "module",
  scripts: { dev: "vite", build: "tsc && vite build", app: "tauri dev", test: "vitest run" },
  dependencies: {
    "@codemirror/view": "^6.44.0",
    "@fontsource-variable/geist": "^5.3.0",
    "@fontsource-variable/inter": "^5.3.0",
    "@lezer/highlight": "^1.2.5",
    "@phosphor-icons/react": "^2.1.7",
    "@shadcn/react": "^0.3.1",
    "@tabler/icons-react": "^3.31.0",
    "@tauri-apps/api": "^2.5.0",
    "motion": "^12.9.2",
    react: "^19.1.0",
    "react-dom": "^19.1.0",
    "react-resizable-panels": "^3.0.2",
    shiki: "^3.4.0",
    sonner: "^2.0.3",
    streamdown: "^1.0.12",
  },
  devDependencies: {
    "@tailwindcss/vite": "^4.1.7",
    "@types/react": "^19.1.4",
    typescript: "^5.8.3",
    vite: "^6.3.5",
    vitest: "^3.1.3",
  },
};
const pkgNew = {
  ...pkgOld,
  version: "2.4.0",
  dependencies: { ...pkgOld.dependencies, "@fontsource/ibm-plex-mono": "^5.3.0" },
  devDependencies: { ...pkgOld.devDependencies, vitest: "^3.2.0" },
};
// Keys in the order a package.json keeps them.
const sorted = (p: typeof pkgNew) => ({
  ...p,
  dependencies: Object.fromEntries(Object.entries(p.dependencies).sort(([a], [b]) => a.localeCompare(b))),
});

const sidebarOld = `import { IconMessage } from "@tabler/icons-react";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { useTelegram } from "@/telegram/store";

export function ChatsGroup({ go }: { go: (view: string) => void }) {
  const tg = useTelegram();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={() => go("chats")}>
          <IconMessage />
          All chats
        </SidebarMenuButton>
      </SidebarMenuItem>
      {tg.folders.map((f) => (
        <SidebarMenuItem key={f.id}>
          <SidebarMenuButton onClick={() => go(\`folder:\${f.id}\`)}>
            <IconMessage />
            {f.title}
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}
`;
const sidebarNew = sidebarOld
  .replace(`import { SidebarMenu, SidebarMenuButton, SidebarMenuItem }`, `import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem }`)
  .replace(`import { useTelegram } from "@/telegram/store";`, `import { useTelegram } from "@/telegram/store";\nimport { unreadChats } from "@/lib/unread";`)
  .replace(`  const tg = useTelegram();`, `  const tg = useTelegram();\n  const allUnread = unreadChats(tg.chats, null).length;`)
  .replace(`          All chats\n        </SidebarMenuButton>`, `          <span>All chats</span>\n        </SidebarMenuButton>\n        {allUnread > 0 && <SidebarMenuBadge>{allUnread}</SidebarMenuBadge>}`);

const unread = `import type { TgChat } from "@/telegram/types";

/** Unread chats, leaving out muted ones as Telegram does. \`folder\` null: every chat. */
export function unreadChats(chats: TgChat[], folder: string | null) {
  return chats.filter((c) => !c.muted && c.unread > 0 && (folder === null || c.folders.includes(folder)));
}
`;

const before: Record<string, string> = {
  "package.json": JSON.stringify(sorted(pkgOld as typeof pkgNew), null, 2) + "\n",
  "src/components/app-sidebar.tsx": sidebarOld,
};
export const MOCK_FILES: Record<string, string> = {
  "package.json": JSON.stringify(sorted(pkgNew), null, 2) + "\n",
  "src/components/app-sidebar.tsx": sidebarNew,
  "src/lib/unread.ts": unread,
};

/** A unified diff of two texts, 3 lines of context, as git writes one. */
function unified(path: string, a: string, b: string): string {
  const x = a.replace(/\n$/, "").split("\n");
  const y = b.replace(/\n$/, "").split("\n");
  const lcs = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops: { t: " " | "-" | "+"; s: string; i: number; j: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) ops.push({ t: " ", s: x[i], i: i++, j: j++ });
    // Removed lines before added ones, as git writes them.
    else if (i < x.length && (j === y.length || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ t: "-", s: x[i], i: i++, j });
    else ops.push({ t: "+", s: y[j], i, j: j++ });
  }
  // Changes and the 3 lines either side, merged where they meet.
  const keep = ops.map((_, k) => ops.slice(Math.max(0, k - 3), k + 4).some((p) => p.t !== " "));
  let out = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
  for (let k = 0; k < ops.length; ) {
    if (!keep[k]) {
      k++;
      continue;
    }
    const start = k;
    while (k < ops.length && keep[k]) k++;
    const h = ops.slice(start, k);
    const oldN = h.filter((o) => o.t !== "+").length;
    const newN = h.filter((o) => o.t !== "-").length;
    out += `@@ -${h[0].i + 1},${oldN} +${h[0].j + 1},${newN} @@\n` + h.map((o) => o.t + o.s + "\n").join("");
  }
  return out;
}

/** The sample session's turn: everything but package.json, which was changed before it. */
export const MOCK_TURN_DIFF =
  unified("src/components/app-sidebar.tsx", before["src/components/app-sidebar.tsx"], MOCK_FILES["src/components/app-sidebar.tsx"]) +
  `diff --git a/src/lib/unread.ts b/src/lib/unread.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/lib/unread.ts\n@@ -0,0 +1,6 @@\n` +
  unread
    .replace(/\n$/, "")
    .split("\n")
    .map((l) => "+" + l + "\n")
    .join("");

export const MOCK_DIFF = unified("package.json", before["package.json"], MOCK_FILES["package.json"]) + MOCK_TURN_DIFF;
