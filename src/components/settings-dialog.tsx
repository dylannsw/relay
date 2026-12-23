import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { queueDelete, usePendingDeletes } from "@/lib/undo-delete";
import { AnimatePresence, motion } from "motion/react";
import {
  IconArrowBackUp,
  IconCheck,
  IconBookmark,
  IconWorld,
  IconChecklist,
  IconChevronDown,
  IconChevronUp,
  IconFolderOpen,
  IconKey,
  IconMail,
  IconMessages,
  IconPhoto,
  IconKeyboard,
  IconLogin2,
  IconLogout,
  IconPalette,
  IconPencil,
  IconPlus,
  IconAlertCircle,
  IconBan,
  IconCircleCheck,
  IconDownload,
  IconRefresh,
  IconRefreshDot,
  IconRestore,
  IconSettings,
  IconSmartHome,
  IconTerminal2,
  IconTrash,
  IconUsers,
} from "@tabler/icons-react";
import { CalendarIcon, CalendarOffIcon } from "@/components/icons";
import { loadBypass, setBypassAllowed, useBypassAllowed } from "@/agent/bypass";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { PillTabs } from "@/components/mail-list";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MailWindow } from "@/components/mail-window";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { quick } from "@/lib/motion";
import {
  ACCENTS,
  APP_ICONS,
  type AppIconId,
  CUSTOM_ACCENT,
  customAccent,
  FONTS,
  GRADIENT_LOOKS,
  isFontInstalled,
  setAppearance,
  TOAST_POSITIONS,
  type ToastPosition,
  useAppearance,
} from "@/appearance";
import { HALO_OFF, HALO_PALETTES, setHaloPalette, useHaloPalette } from "@/halo";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { ColorPicker } from "@/components/color-picker";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { playShockwave } from "@/lib/sfx";
import { checkEverything, CLI_NAMES, installCliUpdate, installUpdate, setAutoUpdate, useUpdater } from "@/updater";
import { AGENTS } from "@/agent/model-pick";
import type { AgentCli } from "@/agent/types";
import { ProviderIcon } from "@/agent/provider-icon";
import { AgentConnections, useAgentConnections } from "@/components/code/agent-connections";
import { appIconSrc, useAppIcon } from "@/app-icon";
import { api, errorText, isTauri } from "@/api";
import type { HistoryConfig } from "@/types";
import { setStatus as setTelegramStatus, useTelegram } from "@/telegram/store";
import { clearSiteColors, TINTS, useTintMode, setTintMode, type TintMode } from "@/browser/site-color";
import { clearBrowserSession } from "@/browser/session";
import { setTitleOnly, useTitleOnly } from "@/browser/bar";
import { LINK_TARGETS, setLinkTarget, useLinkTarget, type LinkTarget } from "@/browser/links";
import { setSleepTimes, SLEEP_OPTIONS, UNLOAD_OPTIONS, useSleepTimes } from "@/browser/store";
import { setTrackingLevel, TRACKING_LEVELS, useTrackingLevel, type TrackingLevel } from "@/browser/tracking";
import { CHAT_WIDTHS, setChatWidth, setCodeWidth, useChatWidth, useCodeWidth, type ChatWidth } from "@/telegram/chat-width";
import { relativeTime } from "@/format";
import {
  FIXED_SHORTCUTS,
  SHORTCUTS,
  bindingOf,
  bindingProblem,
  eventToKey,
  getOverrides,
  isCustomized,
  isRecordingShortcut,
  keyText,
  resetAllBindings,
  resetBinding,
  setBinding,
  setRecordingShortcut,
  useShortcutBindings,
  type ShortcutDef,
} from "@/shortcuts";
import { ColorDot } from "@/components/color-dot";
import { accountColors } from "@/palette";
import type { Account, CalendarInfo, Config, Provider } from "@/types";
import {
  addCalendarFeed,
  removeCalendarFeed,
  setCalendarColor,
  updateCalendarFeed,
  setCalendarHidden,
  setDefaultCalendar,
  syncCalendars,
  useCalendarUpdates,
  useCalendars,
} from "@/calendar/store";
import { saveDisplayName, removeBanner, saveTasksConfig, useTasks, useTasksState } from "@/tasks/store";
import { setQuickAdd, useQuickAdd } from "@/tasks/quick-add";
import { STATUSES, STATUS_META } from "@/tasks/status";
import { sectionKey, type TaskStatus } from "@/tasks/tick";
import { greetingName } from "@/components/home/home-welcome";
import { VaultPathField } from "@/components/obsidian-vault";
import { chooseOrikoSource, importOriko, previewOriko, saveBookmarksAppearance, useBookmarks } from "@/bookmarks/store";
import { BOOKMARK_TILE_SIZES, type BookmarksConfig, type OrikoPreview } from "@/bookmarks/types";
import { chooseBanner } from "@/components/home/home-banner";
import { Tip } from "@/components/tip";

interface Props {
  accounts: Account[];
  onClose: () => void;
  onAccountsChanged: () => void;
  /** Starts a sign-in to add an account, or to sign one in again. */
  onSignIn: (p: Provider) => void;
  signingIn: Provider | null;
  /** Section to open on; otherwise Accounts (or Connections before any account is added). */
  initialSection?: SettingsSection;
}

/**
 * Settings pages, grouped by what they're about: the accounts everything else builds on; each
 * part of the app; Relay itself; and, last, the one-time sign-in setup most people only visit once.
 */
const SECTIONS = [
  { id: "accounts", group: "Accounts", label: "Accounts", icon: IconUsers, note: "Account changes save automatically." },
  { id: "home", group: "Features", label: "Home", icon: IconSmartHome, note: "Home settings save automatically." },
  { id: "mail", group: "Features", label: "Mail", icon: IconMail, note: "Mail settings save automatically." },
  { id: "chats", group: "Features", label: "Chats", icon: IconMessages, note: "Chat settings apply right away." },
  { id: "code", group: "Features", label: "Code", icon: IconTerminal2, note: "Code settings apply right away." },
  { id: "calendar", group: "Features", label: "Calendar", icon: CalendarIcon, note: "Calendar settings save automatically." },
  { id: "tasks", group: "Features", label: "Tasks", icon: IconChecklist, note: "Tasks settings save automatically." },
  { id: "bookmarks", group: "Features", label: "Bookmarks", icon: IconBookmark, note: "Bookmark settings save automatically." },
  { id: "browser", group: "Features", label: "Browser", icon: IconWorld, note: "Browser settings apply right away." },
  { id: "appearance", group: "Relay", label: "Appearance", icon: IconPalette, note: "Appearance changes apply right away." },
  { id: "shortcuts", group: "Relay", label: "Shortcuts", icon: IconKeyboard, note: "Shortcut changes save automatically." },
  { id: "updates", group: "Relay", label: "Updates", icon: IconRefreshDot, note: "Relay updates download from GitHub Releases." },
  { id: "connections", group: "Advanced", label: "Sign-in setup", icon: IconKey, note: "Save to apply sign-in changes." },
] as const;
export type SettingsSection = (typeof SECTIONS)[number]["id"];
type Section = SettingsSection;

export function SettingsDialog({ accounts, onClose, onAccountsChanged, onSignIn, signingIn, initialSection }: Props) {
  const [section, setSection] = useState<Section>(initialSection ?? (accounts.length ? "accounts" : "connections"));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <MailWindow
        className="h-[min(90svh,54rem)] sm:max-w-5xl"
        // While a shortcut is being recorded, Escape cancels that rather than closing Settings.
        onEscapeKeyDown={(e) => isRecordingShortcut() && e.preventDefault()}
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-sonner-toaster]")) event.preventDefault();
        }}
        onClose={onClose}
        icon={<IconSettings />}
        title={<DialogTitle data-label className="truncate text-base font-semibold">Settings</DialogTitle>}
        footer={
          <>
            <span className="truncate px-1.5 text-sm text-muted-foreground">
              {SECTIONS.find((x) => x.id === section)?.note}
            </span>
            <Button className="ml-auto" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <DialogDescription className="sr-only">Manage accounts, features, appearance, keyboard shortcuts, updates, and sign-in setup.</DialogDescription>
        <Tabs
          value={section}
          onValueChange={(v) => setSection(v as Section)}
          orientation="vertical"
          className="min-h-0 flex-1 gap-0"
        >
          {/* A lane for the thumb while it scrolls, as in menus, so it never sits on the selected row. */}
          <ScrollArea menu className="h-full w-48 shrink-0 border-r" viewportClassName="p-2">
          <TabsList className="relative isolate min-h-full w-full items-stretch justify-start gap-0.5 rounded-none bg-transparent p-0">
            {/* One hover fill that slides between the sections, like the app sidebar's. */}
            <SidebarHoverPill rows='[data-slot="tabs-trigger"]' active='[aria-selected="true"]' className="rounded-[7px] corner-smooth bg-tint-hover" />
            {SECTIONS.map((x, i) => (
              <Fragment key={x.id}>
                {/* A small heading where each group (Accounts, Features, Relay, Advanced) starts. */}
                {SECTIONS[i - 1]?.group !== x.group && (
                  <span className={cn("px-3 pb-1 text-xs font-medium text-muted-foreground", i > 0 ? "pt-4" : "pt-1")}>
                    {x.group}
                  </span>
                )}
                <TabsTrigger
                  value={x.id}
                  className="h-9 flex-none justify-start gap-1.5 px-3 text-foreground/75 transition-colors duration-150 hover:text-foreground data-active:transition-none data-active:bg-tint-pressed data-active:text-foreground data-active:shadow-none group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-tint-pressed"
                >
                  <x.icon />
                  {x.label}
                </TabsTrigger>
              </Fragment>
            ))}
          </TabsList>
          </ScrollArea>
          {/* Radix wraps the content in a `display: table` box that grows to fit unbroken text
              (a long path) instead of truncating it; a block keeps it to the pane's width. */}
          <ScrollArea className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div className="px-8 py-6">
            <TabsContent value="home">
              <SectionTitle>{SECTIONS.find((x) => x.id === "home")!.label}</SectionTitle>
              <HomeTab accounts={accounts} />
            </TabsContent>
            <TabsContent value="tasks">
              <SectionTitle>{SECTIONS.find((x) => x.id === "tasks")!.label}</SectionTitle>
              <TasksTab />
            </TabsContent>
            <TabsContent value="bookmarks">
              <SectionTitle>Bookmarks</SectionTitle>
              <BookmarksTab />
            </TabsContent>
            <TabsContent value="browser">
              <SectionTitle>{SECTIONS.find((x) => x.id === "browser")!.label}</SectionTitle>
              <BrowserTab />
            </TabsContent>
            <TabsContent value="calendar">
              <SectionTitle>{SECTIONS.find((x) => x.id === "calendar")!.label}</SectionTitle>
              <CalendarTab accounts={accounts} onAccountsChanged={onAccountsChanged} />
            </TabsContent>
            <TabsContent value="mail">
              <SectionTitle>{SECTIONS.find((x) => x.id === "mail")!.label}</SectionTitle>
              <MailTab />
            </TabsContent>
            <TabsContent value="chats">
              <SectionTitle>{SECTIONS.find((x) => x.id === "chats")!.label}</SectionTitle>
              <ChatsTab />
            </TabsContent>
            <TabsContent value="code">
              <SectionTitle>{SECTIONS.find((x) => x.id === "code")!.label}</SectionTitle>
              <CodeTab />
            </TabsContent>
            <TabsContent value="connections">
              <SectionTitle>{SECTIONS.find((x) => x.id === "connections")!.label}</SectionTitle>
              <ConnectionsTab />
            </TabsContent>
            <TabsContent value="accounts">
              <SectionTitle>{SECTIONS.find((x) => x.id === "accounts")!.label}</SectionTitle>
              <AccountsTab accounts={accounts} onChanged={onAccountsChanged} onSignIn={onSignIn} signingIn={signingIn} />
            </TabsContent>
            <TabsContent value="appearance">
              <SectionTitle>{SECTIONS.find((x) => x.id === "appearance")!.label}</SectionTitle>
              <AppearanceTab />
            </TabsContent>
            <TabsContent value="shortcuts">
              <SectionTitle>{SECTIONS.find((x) => x.id === "shortcuts")!.label}</SectionTitle>
              <ShortcutsTab />
            </TabsContent>
            <TabsContent value="updates">
              <SectionTitle>{SECTIONS.find((x) => x.id === "updates")!.label}</SectionTitle>
              <UpdatesTab />
            </TabsContent>
          </div>
          </ScrollArea>
        </Tabs>
      </MailWindow>
    </Dialog>
  );
}

/** The name Home greets you by; saved when the field loses focus or on Enter. */
function DisplayNameField({ accounts }: { accounts: Account[] }) {
  const { displayName } = useTasksState();
  const [value, setValue] = useState(displayName);
  useEffect(() => setValue(displayName), [displayName]);
  const fallback = greetingName("", accounts.map((a) => a.displayName));
  const commit = () => {
    if (value.trim() === displayName) return;
    saveDisplayName(value).catch((e) => toast.error(errorText(e)));
  };
  return (
    <Input
      aria-label="Display name"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      placeholder={fallback || "Your name"}
      className={FIELD_WIDTH}
    />
  );
}

function HomeTab({ accounts }: { accounts: Account[] }) {
  const t = useTasksState();
  const cfg = t.config;
  const save = (patch: Parameters<typeof saveTasksConfig>[0]) =>
    saveTasksConfig(patch).catch((e) => toast.error(errorText(e)));

  if (!cfg) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex flex-col divide-y">
      <SettingRow
        title="Display name"
        description="Home greets you with “Welcome back” and this name. Leave it empty to use your first mail account's name."
      >
        <DisplayNameField accounts={accounts} />
      </SettingRow>
      <SettingRow
        title="Banner picture"
        description={
          cfg.bannerImage
            ? "Relay keeps its own copy in its data folder on this PC (not synced). Hover the banner on Home to reposition it."
            : "Shown across the top of Home. Relay keeps its own copy in its data folder on this PC (not synced)."
        }
      >
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" onClick={() => void chooseBanner(t.vaultPath)}>
            <IconPhoto />
            {cfg.bannerImage ? "Change…" : "Choose…"}
          </Button>
          {cfg.bannerImage && (
            <Button variant="destructive" onClick={() => void removeBanner(cfg.bannerImage)}>
              Remove
            </Button>
          )}
        </div>
      </SettingRow>
      <SettingRow title="Banner height" description="How tall the banner is on Home. The greeting and overview move down with it.">
        <PillTabs
          id="banner-height"
          value={cfg.bannerHeight ?? "m"}
          items={BANNER_SIZES}
          onChange={(v) => void save({ bannerHeight: v })}
        />
      </SettingRow>
      <SettingRow title="Dotted banner" description="Draw the banner as a matrix of dots in the picture's colours.">
        <Switch checked={cfg.bannerDots} onCheckedChange={(on) => void save({ bannerDots: on })} aria-label="Dotted banner" />
      </SettingRow>
      <SettingRow title="Glow when adding a task" description="A halo of light sweeps up Home each time you add a task.">
        <HaloSwatches />
      </SettingRow>
    </div>
  );
}

const BANNER_SIZES = [
  { id: "s", label: "S" },
  { id: "m", label: "M" },
  { id: "l", label: "L" },
] as const;

/** The add-task glow's palettes, each drawn as its four rings, then a choice to turn it off. */
function HaloSwatches() {
  const { resolvedTheme } = useTheme();
  const chosen = useHaloPalette();
  const ring = (color: string) => `0 0 0 2px var(--background), 0 0 0 3.5px ${color}`;
  const swatch =
    "flex size-6 items-center justify-center rounded-full transition-[box-shadow,scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-110 focus-visible:scale-110";

  return (
    <div className="flex shrink-0 items-center gap-2.5">
      {HALO_PALETTES.map((p) => {
        const rings = (resolvedTheme === "dark" ? p.dark : p.light).map((c) => `rgb(${c.join(" ")})`);
        const selected = chosen === p.id;
        return (
          <Tooltip key={p.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={p.label}
                aria-pressed={selected}
                onClick={() => setHaloPalette(p.id)}
                className={swatch}
                style={{
                  background: `linear-gradient(135deg, ${rings.join(", ")})`,
                  boxShadow: selected ? ring(rings[1]) : undefined,
                }}
              />
            </TooltipTrigger>
            <TooltipContent>{p.label}</TooltipContent>
          </Tooltip>
        );
      })}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Off"
            aria-pressed={chosen === HALO_OFF}
            onClick={() => setHaloPalette(HALO_OFF)}
            data-icon="sm"
            className={cn(swatch, "bg-muted text-muted-foreground [&_svg]:size-3.5")}
            style={{ boxShadow: chosen === HALO_OFF ? ring("var(--muted-foreground)") : undefined }}
          >
            <IconBan />
          </button>
        </TooltipTrigger>
        <TooltipContent align="end">Off</TooltipContent>
      </Tooltip>
    </div>
  );
}

const NO_SECTION = "__default__";

/** Tasks: where they come from (the Obsidian vault and the Tick plugin's notes), and where Add as task puts new ones. */
function TasksTab() {
  const t = useTasks();
  const quick = useQuickAdd();
  const cfg = t.config;

  if (!cfg) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex flex-col divide-y">
      <SettingRow
        title="Obsidian vault"
        description="Tasks and Bookmarks share this vault. Relay reads the current task note locations from Tick in Obsidian."
        stacked
      >
        <VaultPathField vaultPath={cfg.vaultPath} />
        {cfg.vaultPath &&
          (t.status === "error" ? (
            <p className="flex items-start gap-2 text-sm text-destructive">
              <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
              {t.error}
            </p>
          ) : (
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-1.5 rounded-lg border px-4 py-3 text-sm">
              <dt className="text-muted-foreground">To-do note</dt>
              <dd className="truncate font-mono text-xs">{t.todo?.path}</dd>
              <dt className="text-muted-foreground">Completed note</dt>
              <dd className="truncate font-mono text-xs">{t.completed?.path || "Not set"}</dd>
              <dt className="text-muted-foreground">Default section</dt>
              <dd className="truncate">{t.settings.defaultSection}</dd>
              <dd className="col-span-2 pt-1 text-xs text-muted-foreground">
                These come from the Tick plugin's settings in Obsidian.
              </dd>
            </dl>
          ))}
      </SettingRow>
      {cfg.vaultPath && t.status === "ready" && (
        <SettingRow
          title="Add as task"
          description="Where a task goes when you right-click highlighted text in a message or chat and choose Add as task."
        >
          <div className="flex items-center gap-2">
            <Select value={quick.section || NO_SECTION} onValueChange={(v) => setQuickAdd({ section: v === NO_SECTION ? "" : v })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_SECTION}>No category</SelectItem>
                {t.sections
                  .filter((s) => sectionKey(s) !== sectionKey(t.settings.defaultSection))
                  .map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <Select value={quick.status} onValueChange={(v) => setQuickAdd({ status: v as TaskStatus })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {STATUS_META[s].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </SettingRow>
      )}
    </div>
  );
}

// Stored as medium / large / huge, shown as S / M / L.
const BOOKMARK_DATE_OPTIONS = {
  none: "None", clippedDate: "Clipped date", publishedDate: "Published date",
};
const BOOKMARK_PROPERTY_OPTIONS = {
  none: "None", categories: "Categories", tags: "Tags", status: "Status", author: "Author",
};

function BookmarkSelect<K extends string>({ label, value, options, onChange }: {
  label: string;
  value: K;
  options: Record<K, string>;
  onChange: (value: K) => void;
}) {
  return (
    <Select value={value} onValueChange={(value) => onChange(value as K)}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {Object.entries<string>(options).map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function BookmarksTab() {
  const { snapshot, error, config, source: chosen, preview } = useBookmarks();
  const tasks = useTasksState();
  const vaultPath = snapshot?.vaultPath ?? tasks.config?.vaultPath ?? "";
  const source = chosen && chosen.vaultPath === vaultPath ? chosen.path : snapshot?.orikoSource ?? "";
  const summary = preview?.source === source && preview.vaultPath === vaultPath ? preview : null;
  const lastImport = snapshot?.orikoImport;
  const pending = preview?.pending;
  const update = (patch: Partial<BookmarksConfig>) => saveBookmarksAppearance(patch);

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Obsidian vault" description="Tasks and Bookmarks share this vault." stacked>
        <VaultPathField vaultPath={vaultPath} disabled={pending === "import"} />
        <p className="break-all text-xs text-muted-foreground">
          {snapshot?.collectionPath ?? "Bookmarks are stored under Relay/Bookmarks in your vault."}
        </p>
        {(error ?? snapshot?.error) && <p className="text-sm text-destructive">{error ?? snapshot?.error}</p>}
      </SettingRow>
      <Subsection title="Appearance">
        {config ? (
          <div className="divide-y">
            <SettingRow title="Tile size" description="Set the size of tiles on the bookmark wall.">
              <PillTabs id="bookmark-tile-size" value={config.tileSize} items={BOOKMARK_TILE_SIZES} onChange={(tileSize) => update({ tileSize })} />
            </SettingRow>
            <SettingRow title="Autoplay previews" description="Play visible video previews muted. Reduce Motion disables autoplay.">
              <Switch aria-label="Autoplay previews" checked={config.autoplayPreviews} onCheckedChange={(autoplayPreviews) => update({ autoplayPreviews })} />
            </SettingRow>
            <SettingRow title="Open videos muted" description="Start videos with the sound off.">
              <Switch aria-label="Open videos muted" checked={config.openVideosMuted} onCheckedChange={(openVideosMuted) => update({ openVideosMuted })} />
            </SettingRow>
            <SettingRow title="Top badge" description="Choose which date to show on each tile.">
              <BookmarkSelect label="Top badge" value={config.topBadge} options={BOOKMARK_DATE_OPTIONS} onChange={(topBadge) => update({ topBadge })} />
            </SettingRow>
            <SettingRow title="Bottom badge" description="Choose the property to show below the title.">
              <BookmarkSelect label="Bottom badge" value={config.bottomBadge} options={BOOKMARK_PROPERTY_OPTIONS} onChange={(bottomBadge) => update({ bottomBadge })} />
            </SettingRow>
          </div>
        ) : <Spinner aria-label="Loading bookmark appearance" />}
      </Subsection>
      <Subsection title="Import from Oriko" description="Copy your collection into this vault’s Bookmarks Home.">
        <div className="flex gap-2">
          <Input aria-label="Oriko source folder" className="flex-1 font-mono text-xs" readOnly value={source} placeholder="No Oriko folder detected" />
          <Button variant="outline" onClick={() => void chooseOrikoSource(vaultPath, source)} disabled={!vaultPath || !!pending}>
            <IconFolderOpen /> {source ? "Change…" : "Choose…"}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!source || !vaultPath || !!pending} onClick={() => void previewOriko(vaultPath, source)}>
            {pending === "preview" && <Spinner />}
            Preview import
          </Button>
          <Button disabled={!summary?.result || !!pending || !summary.result.noteCount} onClick={() => void importOriko(vaultPath, source)}>
            {pending === "import" && <Spinner />}
            {pending === "import" ? "Importing bookmarks…" : "Import bookmarks"}
          </Button>
        </div>
        {summary?.result && (
          <div className="space-y-2 rounded-lg border p-3" aria-live="polite">
            <p className="text-sm font-medium">Import preview</p>
            <p className="text-sm text-muted-foreground">
              {orikoCount(summary.result.noteCount, "note")} and {orikoCount(summary.result.attachmentCount, "attachment")} found.
            </p>
            <OrikoCounts preview={summary.result} />
          </div>
        )}
        {summary?.error && <p role="alert" className="text-sm text-destructive">{summary.error}</p>}
        {lastImport && (
          <div className="space-y-2 rounded-lg border p-3" aria-live="polite">
            <p className="text-sm font-medium">Last import</p>
            <p className="text-sm text-muted-foreground">
              Imported {orikoCount(lastImport.importedNotes, "bookmark")} and copied {orikoCount(lastImport.copiedAttachments, "attachment")}.
            </p>
            <OrikoCounts preview={lastImport.preview} />
          </div>
        )}
      </Subsection>
    </div>
  );
}

function orikoCount(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function OrikoCounts({ preview }: { preview: OrikoPreview }) {
  const details = preview.unresolved.length + preview.warnings.length;
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      <p>
        {preview.alreadyImported} previously imported · {orikoCount(preview.filenameCollisions, "filename collision")} · {orikoCount(preview.urlCollisions, "matching URL group")} · {preview.recoveredMedia} media recovered · {orikoCount(preview.unresolved.length, "unresolved reference")}
      </p>
      {details > 0 && (
        <details>
          <summary className="cursor-pointer">View import details</summary>
          <ScrollArea className="mt-2 max-h-40"><ul className="space-y-1 break-all">
            {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            {preview.unresolved.map(({ note, reference, reason }) => (
              <li key={JSON.stringify([note, reference])}><strong>{note}</strong> · {reference} · {reason}</li>
            ))}
          </ul></ScrollArea>
        </details>
      )}
    </div>
  );
}

/** Google calendars: which show, their colors, and where new events go. */
function CalendarTab({ accounts, onAccountsChanged }: { accounts: Account[]; onAccountsChanged: () => void }) {
  const cal = useCalendars();
  const google = accounts.filter((a) => a.provider === "google");
  // A finished sync changes each account's "synced" time and errors.
  useCalendarUpdates(onAccountsChanged);

  if (cal.status === "loading") {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  const writable = cal.calendars.filter((c) => c.canWrite && !c.hidden);
  const defaultCal = cal.calendars.find((c) => c.isDefault);
  const pendingDeletes = usePendingDeletes();
  const feeds = cal.calendars.filter((c) => c.isFeed && !pendingDeletes.has(`feed:${c.id}`));
  const lastSync = Math.max(0, ...google.map((a) => a.calendarSync ?? 0), ...feeds.map((c) => c.lastSync ?? 0)) || null;

  const sync = () => syncCalendars().catch((e) => toast.error(errorText(e)));

  return (
    <div className="flex flex-col divide-y">
      {google.length > 0 && (
        <SettingRow title="Default calendar" description="New events go here. You can pick another calendar on each event.">
          <Select
            value={defaultCal?.id ?? ""}
            onValueChange={(id) => void setDefaultCalendar(id).catch((e) => toast.error(errorText(e)))}
            disabled={writable.length === 0}
          >
            <SelectTrigger>
              <SelectValue placeholder="No calendar yet" />
            </SelectTrigger>
            <SelectContent>
              {google.map((a) => {
                const own = writable.filter((c) => c.accountId === a.id);
                if (own.length === 0) return null;
                return (
                  <SelectGroup key={a.id}>
                    <SelectLabel>{a.email}</SelectLabel>
                    {own.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        <ColorDot color={c.colors.base} className="size-2.5" />
                        <span className="truncate">{calendarName(c)}</span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                );
              })}
            </SelectContent>
          </Select>
        </SettingRow>
      )}
      <SettingRow
        title="Sync"
        description={`Relay checks Google calendars every 5 minutes and subscribed ones every 15${lastSync ? `; last synced ${relativeTime(lastSync)}` : ""}.`}
      >
        <Button variant="outline" className="shrink-0" disabled={cal.syncing} onClick={() => void sync()}>
          {cal.syncing ? <Spinner /> : <IconRefresh />}
          Sync now
        </Button>
      </SettingRow>
      {cal.error && (
        <p className="flex items-start gap-2 py-4 text-sm text-destructive">
          <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
          {cal.error}
        </p>
      )}
      <Subsection title="Google calendars" description="Tick the calendars to show on the Calendar page and choose each one's color.">
        {google.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-3.5 text-sm text-muted-foreground">
            Add a Gmail account to see its Google calendars here, or subscribe to a calendar by its address below.
          </p>
        ) : (
          <div className="flex flex-col gap-5">
            {google.map((a) => (
              <AccountCalendars
                key={a.id}
                account={a}
                calendars={cal.calendars.filter((c) => c.accountId === a.id)}
                onAccountsChanged={onAccountsChanged}
              />
            ))}
          </div>
        )}
      </Subsection>
      <FeedCalendars feeds={feeds} />
    </div>
  );
}

/** Calendars subscribed by an .ics address: view-only, for accounts Relay can't sign in to. */
function FeedCalendars({ feeds }: { feeds: CalendarInfo[] }) {
  return (
    <Subsection
      title="Subscribed by URL"
      description="View-only calendars from an iCal address, for when your organization won't let Relay connect to the account."
      action={
        <FeedDialog>
          <Button variant="outline" size="sm" className="shrink-0">
            <IconPlus />
            Add by URL
          </Button>
        </FeedDialog>
      }
    >
      {feeds.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-3.5 text-sm text-muted-foreground">No subscribed calendars yet.</p>
      ) : (
        <div className="flex flex-col divide-y rounded-lg border">
          {feeds.map((c) => (
            <CalendarRow key={c.id} calendar={c} actions={<FeedActions calendar={c} />} />
          ))}
        </div>
      )}
    </Subsection>
  );
}

/** A heading for a group of settings within a page, with an optional button on the right. */
function Subsection({ title, description, action, children }: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 py-5 first:pt-0">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="text-xs leading-snug text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Adds a subscribed calendar, or (with `feed`) renames one or gives it a new address. */
function FeedDialog({ feed, children }: { feed?: CalendarInfo; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = (next: boolean) => {
    setOpen(next);
    if (next) {
      setUrl("");
      setName(feed?.name ?? "");
      setError(null);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (feed) {
        await updateCalendarFeed(feed.id, name, url.trim() || null);
      } else {
        await addCalendarFeed(url, name);
      }
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && reset(v)}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{feed ? `Edit ${feed.name}` : "Subscribe to a calendar"}</DialogTitle>
          <DialogDescription>
            In Google Calendar on the web, open Settings, pick the calendar under "Settings for my calendars", and copy
            the <span className="font-medium text-foreground">Secret address in iCal format</span>. Any .ics address works.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="feed-url">{feed ? "New address" : "Address"}</FieldLabel>
              <Input
                id="feed-url"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder={feed ? "Leave empty to keep the current one" : "https://calendar.google.com/calendar/ical/…/basic.ics"}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                aria-invalid={!!error || undefined}
              />
              <FieldDescription>
                Anyone with this address can see the calendar, so Relay keeps it encrypted on this PC and never shows it
                again. If it leaks, reset it in Google Calendar and paste the new one here.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="feed-name">Name</FieldLabel>
              <Input
                id="feed-name"
                autoComplete="off"
                placeholder="The calendar's own name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          </FieldGroup>
          {error && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={busy || (!feed && !url.trim())}>
              {busy && <Spinner />}
              {busy ? "Reading calendar…" : feed ? "Save" : "Subscribe"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FeedActions({ calendar: c }: { calendar: CalendarInfo }) {
  const remove = () => queueDelete([`feed:${c.id}`], "Calendar unsubscribed", () => removeCalendarFeed(c.id), c.name);
  return (
    <>
      <Tooltip>
        <FeedDialog feed={c}>
          <TooltipTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label={`Edit ${c.name}`}>
              <IconPencil />
            </Button>
          </TooltipTrigger>
        </FeedDialog>
        <TooltipContent align="end">Rename or change address</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="destructive" size="icon-sm" aria-label={`Unsubscribe from ${c.name}`} onClick={remove}>
            <IconTrash />
          </Button>
        </TooltipTrigger>
        <TooltipContent align="end">Unsubscribe</TooltipContent>
      </Tooltip>
    </>
  );
}

/** Google names an account's main calendar after its address; the heading already shows that. */
function calendarName(c: CalendarInfo) {
  return c.isPrimary && c.name === c.accountEmail ? "Main calendar" : c.name;
}

const ACCESS_TEXT: Record<string, string> = {
  owner: "Yours",
  writer: "You can edit",
  reader: "View only",
  freeBusyReader: "Free/busy only",
};

function AccountCalendars({ account: a, calendars, onAccountsChanged }: {
  account: Account;
  calendars: CalendarInfo[];
  onAccountsChanged: () => void;
}) {
  const [granting, setGranting] = useState(false);

  const grant = async () => {
    setGranting(true);
    try {
      await api.grantCalendarAccess(a.id);
      onAccountsChanged();
      await syncCalendars();
    } catch (e) {
      const text = errorText(e);
      if (text !== "Sign-in cancelled.") toast.error(text);
    } finally {
      setGranting(false);
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <h4 className="truncate text-sm text-muted-foreground">{a.email}</h4>
        {a.calendarAccess && (
          <span className={cn("shrink-0 text-xs", a.calendarError ? "text-destructive" : "text-muted-foreground")}>
            {a.calendarError ? "Couldn't sync" : a.calendarSync ? `Synced ${relativeTime(a.calendarSync)}` : "Not synced yet"}
          </span>
        )}
      </div>
      {!a.calendarAccess ? (
        <div className="flex items-center gap-4 rounded-lg border border-dashed px-4 py-3.5">
          <CalendarOffIcon className="size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-medium">Calendar access needed</div>
            <div className="text-muted-foreground">
              This account was added before Relay had a calendar. Sign in once more and keep the Calendar boxes ticked.
            </div>
          </div>
          {granting ? (
            <div className="flex shrink-0 items-center gap-2">
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                Waiting for Google…
              </span>
              <Button variant="ghost" size="sm" onClick={() => void api.cancelSignIn()}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button className="shrink-0" onClick={() => void grant()}>
              <IconLogin2 />
              Allow access
            </Button>
          )}
        </div>
      ) : (
        <>
          {a.calendarError && (
            <p className="flex items-start gap-2 text-sm text-destructive">
              <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
              {a.calendarError}
            </p>
          )}
          {calendars.length === 0 ? (
            <p className="rounded-lg border px-4 py-3.5 text-sm text-muted-foreground">
              {a.calendarError ? "No calendars yet." : "Calendars appear here after the first sync."}
            </p>
          ) : (
            <div className="flex flex-col divide-y rounded-lg border">
              {calendars.map((c) => (
                <CalendarRow key={c.id} calendar={c} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function CalendarRow({ calendar: c, actions }: { calendar: CalendarInfo; actions?: React.ReactNode }) {
  const saved = c.customColor ?? c.googleColor;
  const [color, setColor] = useState(saved);
  useEffect(() => setColor(saved), [saved]);
  const timer = useRef<number | undefined>(undefined);
  const fail = useCallback((e: unknown) => toast.error(errorText(e)), []);

  // The picker reports every drag step; save once it settles so the preview keeps up without a flood of writes.
  const pick = (next: string) => {
    setColor(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (next.toLowerCase() !== saved.toLowerCase()) void setCalendarColor(c.id, next).catch(fail);
    }, 200);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const subtitle = [
    c.isPrimary && calendarName(c) !== "Main calendar" ? "Main calendar" : null,
    ACCESS_TEXT[c.accessRole] ?? c.accessRole,
    c.isFeed ? (c.lastSync ? `Synced ${relativeTime(c.lastSync)}` : "Not synced yet") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <Checkbox
        checked={!c.hidden}
        onCheckedChange={(v) => void setCalendarHidden(c.id, v !== true).catch(fail)}
        aria-label={`Show ${calendarName(c)}`}
      />
      <ColorPicker label={`Color of ${calendarName(c)}`} value={color} onChange={pick} presets={CALENDAR_COLORS} />
      <div className={cn("min-w-0 flex-1 transition-opacity", c.hidden && "opacity-50")}>
        <div className="truncate text-sm">{calendarName(c)}</div>
        <div className="truncate text-xs text-muted-foreground">
          {subtitle}
          {c.lastError && <span className="text-destructive"> · {c.lastError}</span>}
        </div>
      </div>
      {/* Everything you can do to the calendar, together at the row's end. */}
      {(c.customColor || actions) && (
        <div className="flex shrink-0 items-center gap-1.5">
          {c.customColor && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline" size="icon-sm" onClick={() => void setCalendarColor(c.id, null).catch(fail)}>
                  <IconArrowBackUp />
                  <span className="sr-only">{c.isFeed ? "Use the original color" : "Use Google's color"}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent align="end">{c.isFeed ? "Use the original color" : "Use Google's color"}</TooltipContent>
            </Tooltip>
          )}
          {actions}
        </div>
      )}
    </div>
  );
}

function ConnectionsTab() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getConfig().then(setCfg).catch((e) => toast.error(errorText(e)));
  }, []);

  if (!cfg) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }
  const set = (patch: Partial<Config>) => setCfg({ ...cfg, ...patch });

  const save = async () => {
    setSaving(true);
    try {
      setCfg(await api.saveConfig({ ...cfg, shortcuts: getOverrides() }));
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FieldGroup>
      <FieldDescription>
        Relay signs in with your own app registrations, so your mail and calendars only travel between this PC and
        Google or Microsoft. You set these up once; step-by-step instructions are in <code>docs/SETUP.md</code>.
      </FieldDescription>
      <FieldSet>
        <FieldLegend>Google</FieldLegend>
        <Field>
          <FieldLabel htmlFor="g-id">OAuth client ID (Desktop app)</FieldLabel>
          <Input id="g-id" value={cfg.googleClientId} onChange={(e) => set({ googleClientId: e.target.value })} placeholder="1234-abc.apps.googleusercontent.com" />
        </Field>
        <Field>
          <FieldLabel htmlFor="g-secret">OAuth client secret</FieldLabel>
          <Input id="g-secret" type="password" value={cfg.googleClientSecret} onChange={(e) => set({ googleClientSecret: e.target.value })} placeholder="GOCSPX-…" />
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <FieldLegend>Microsoft</FieldLegend>
        <Field>
          <FieldLabel htmlFor="ms-id">Application (client) ID</FieldLabel>
          <Input id="ms-id" value={cfg.microsoftClientId} onChange={(e) => set({ microsoftClientId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" />
          <FieldDescription>One registration covers Outlook.com, work and school accounts.</FieldDescription>
        </Field>
      </FieldSet>
      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}>
          {saving && <Spinner />}
          Save
        </Button>
      </div>
    </FieldGroup>
  );
}

/** How often Relay checks for mail and how much it keeps; each saves when you leave the field. */
function MailTab() {
  const [cfg, setCfg] = useState<Config | null>(null);

  useEffect(() => {
    api.getConfig().then(setCfg).catch((e) => toast.error(errorText(e)));
  }, []);

  if (!cfg) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  const commit = async (patch: Partial<Config>) => {
    const next = { ...cfg, ...patch };
    setCfg(next);
    try {
      setCfg(await api.saveConfig({ ...next, shortcuts: getOverrides() }));
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Check for new mail" description="How many seconds Relay waits between asking Google and Microsoft for new messages.">
        <NumberField
          label="Seconds between checks"
          value={cfg.syncIntervalSecs}
          min={30}
          max={3600}
          onCommit={(n) => void commit({ syncIntervalSecs: n })}
        />
      </SettingRow>
      <SettingRow title="Messages kept per account" description="For Microsoft accounts: how many of the latest messages Relay keeps on this PC. Gmail keeps your whole mailbox.">
        <NumberField
          label="Messages kept per account"
          value={cfg.messagesPerAccount}
          min={10}
          max={500}
          onCommit={(n) => void commit({ messagesPerAccount: n })}
        />
      </SettingRow>
    </div>
  );
}

/** Narrow or Wide, for one of the two conversation widths (telegram/chat-width.ts). */
function WidthSelect({ value, onChange }: { value: ChatWidth; onChange: (w: ChatWidth) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as ChatWidth)}>
      <SelectTrigger aria-label="Conversation width"><SelectValue /></SelectTrigger>
      <SelectContent>
        {(Object.keys(CHAT_WIDTHS) as ChatWidth[]).map((id) => (
          <SelectItem key={id} value={id}>{CHAT_WIDTHS[id].label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Browser: where links open, the toolbar, sleeping and unloading tabs, tracking prevention, clearing data, and history. */
function BrowserTab() {
  const target = useLinkTarget();
  const times = useSleepTimes();
  const tint = useTintMode();
  const titleOnly = useTitleOnly();
  const tracking = useTrackingLevel();
  const [clearing, setClearing] = useState(false);
  const clear = async (permissionsOnly: boolean) => {
    setClearing(true);
    try {
      await api.browser.clear(permissionsOnly);
      if (!permissionsOnly) { clearSiteColors(); clearBrowserSession(); await api.history.clear(null); }
      toast.success(permissionsOnly ? "Browser permissions and settings reset" : "Browser data cleared");
    } catch (error) { toast.error(errorText(error)); }
    finally { setClearing(false); }
  };
  return (
    <div className="flex flex-col gap-8">
    <div className="flex flex-col divide-y">
      <SettingRow title="Open links in" description="Where web links from mail, chats, calendar, bookmarks and Code open. Email addresses and meeting links always use your default apps.">
        <Select value={target} onValueChange={(v) => setLinkTarget(v as LinkTarget)}>
          <SelectTrigger aria-label="Open links in"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(Object.keys(LINK_TARGETS) as LinkTarget[]).map((id) => (
              <SelectItem key={id} value={id}>{LINK_TARGETS[id]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow title="Show only the page title" description="The address bar shows the page's title instead of its domain and title. Pages without a title still show their domain.">
        <Switch checked={titleOnly} onCheckedChange={setTitleOnly} aria-label="Show only the page title" />
      </SettingRow>
      <SettingRow title="Toolbar colour" description="Match the page colour. On page load skips scroll tracking and uses less power.">
        <Select value={tint} onValueChange={(v) => setTintMode(v as TintMode)}>
          <SelectTrigger aria-label="Toolbar colour"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(TINTS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow title="Put tabs to sleep after" description="Relay asks inactive tabs to pause and release memory.">
        <MinutesSelect label="Put tabs to sleep after" value={times.sleep} options={SLEEP_OPTIONS} onChange={(sleep) => setSleepTimes({ sleep })} />
      </SettingRow>
      <SettingRow title="Unload tabs after" description="Unloading keeps only the address. History and unsaved work can be lost.">
        <MinutesSelect label="Unload tabs after" value={times.unload} options={UNLOAD_OPTIONS} onChange={(unload) => setSleepTimes({ unload })} />
      </SettingRow>
      <SettingRow title="Tracking prevention" description={`${TRACKING_LEVELS[tracking].detail} Applies to every site.`}>
        <Select value={tracking} onValueChange={(v) => setTrackingLevel(v as TrackingLevel)}>
          <SelectTrigger aria-label="Tracking prevention"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(Object.keys(TRACKING_LEVELS) as TrackingLevel[]).map((id) => <SelectItem key={id} value={id}>{TRACKING_LEVELS[id].label}</SelectItem>)}
          </SelectContent>
        </Select>
      </SettingRow>
      {[true, false].map(permissionsOnly => {
        const title = permissionsOnly ? "Reset site permissions" : "Clear browsing data";
        const description = permissionsOnly
          ? "Sites ask again for camera, microphone, location, notifications, the clipboard, several downloads and autoplay. Reset what you've allowed or blocked."
          : "Remove browser cookies, history, cache, saved passwords, autofill, site settings and toolbar colours. This signs you out of websites.";
        return <SettingRow key={title} title={title} description={description}>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button disabled={clearing || !isTauri} size="sm" variant="outline">{permissionsOnly ? "Reset" : "Clear"}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{title}?</AlertDialogTitle>
                <AlertDialogDescription>{description} Close all browser tabs first. Relay accounts and bookmarked files stay on this device.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void clear(permissionsOnly)}>{title}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </SettingRow>;
      })}
    </div>
    <HistorySettings />
    </div>
  );
}

const KEEP_HISTORY: Record<number, string> = { 0: "Forever", 365: "1 year", 90: "90 days", 30: "30 days", 7: "7 days" };
const HOUR = 3_600_000;
const CLEAR_RANGES: Record<string, { label: string; since: () => number | null }> = {
  hour: { label: "Last hour", since: () => Date.now() - HOUR },
  day: { label: "Last 24 hours", since: () => Date.now() - 24 * HOUR },
  week: { label: "Last 7 days", since: () => Date.now() - 7 * 24 * HOUR },
  all: { label: "All time", since: () => null },
};

/** Browser > History: what Relay remembers, what the address bar does with it, and clearing it. */
function HistorySettings() {
  const [cfg, setCfg] = useState<HistoryConfig | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [range, setRange] = useState("hour");
  const [clearing, setClearing] = useState(false);
  const refresh = () => api.history.count().then(setCount, () => {});
  useEffect(() => {
    api.getConfig().then((c) => setCfg(c.history)).catch((e) => toast.error(errorText(e)));
    void refresh();
  }, []);
  const save = (patch: Partial<HistoryConfig>) => {
    if (!cfg) return;
    const next = { ...cfg, ...patch };
    setCfg(next);
    api.history.saveConfig(next).then((c) => { setCfg(c.history); void refresh(); }, (e) => { setCfg(cfg); toast.error(errorText(e)); });
  };
  const clear = async () => {
    setClearing(true);
    try {
      await api.history.clear(CLEAR_RANGES[range]!.since());
      void refresh();
      toast.success("History cleared");
    } catch (e) { toast.error(errorText(e)); }
    finally { setClearing(false); }
  };
  if (!cfg) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">History</h3>
      <div className="flex flex-col divide-y">
        <SettingRow title="Remember browsing history" description="Keep the pages you visit on this device, so the address bar can suggest them. Private to Relay: nothing is sent anywhere.">
          <Switch checked={cfg.remember} onCheckedChange={(remember) => save({ remember })} aria-label="Remember browsing history" />
        </SettingRow>
        <SettingRow title="Keep history for" description="Older visits are forgotten when Relay starts and when you change this.">
          <MinutesSelect label="Keep history for" value={cfg.keepDays} options={KEEP_HISTORY} onChange={(keepDays) => save({ keepDays })} />
        </SettingRow>
        <SettingRow title="Suggest visited pages" description="List pages you've visited above the actions when you type in the command bar. Shift+Delete forgets the highlighted one.">
          <Switch checked={cfg.suggest} onCheckedChange={(suggest) => save({ suggest })} aria-label="Suggest visited pages" />
        </SettingRow>
        <SettingRow title="Autofill addresses" description="Finish a site's address inside the Browser's address bar as you type, like github.com/ after “git”.">
          <Switch checked={cfg.autofill} onCheckedChange={(autofill) => save({ autofill })} aria-label="Autofill addresses" />
        </SettingRow>
        <SettingRow title="Clear history" description={count === null ? "Forget the pages you've visited." : `${count.toLocaleString()} ${count === 1 ? "page" : "pages"} remembered. Cookies and site data stay; clear those under Clear browsing data.`}>
          <div className="flex items-center gap-2">
            <Select value={range} onValueChange={setRange}>
              <SelectTrigger aria-label="Time range"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CLEAR_RANGES).map(([id, r]) => <SelectItem key={id} value={id}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button disabled={clearing || !count} size="sm" variant="outline">Clear</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Clear history?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This forgets the pages you visited ({CLEAR_RANGES[range]!.label.toLowerCase()}), so they stop appearing in suggestions. It can't be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void clear()}>Clear history</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </SettingRow>
      </div>
    </section>
  );
}

function MinutesSelect({ label, value, options, onChange }: {
  label: string;
  value: number;
  options: Record<number, string>;
  onChange: (minutes: number) => void;
}) {
  // A time saved that isn't on the list (set by hand) still shows.
  const all: Record<number, string> = value in options ? options : { ...options, [value]: `${value} minutes` };
  // Never (0) goes last.
  const ids = Object.keys(all).map(Number).sort((a, b) => (a || Infinity) - (b || Infinity));
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {ids.map((id) => <SelectItem key={id} value={String(id)}>{all[id]}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function ChatsTab() {
  const width = useChatWidth();
  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Conversation width" description="How wide messages and the message box can grow in chats. In a wider window they stay centred.">
        <WidthSelect value={width} onChange={setChatWidth} />
      </SettingRow>
    </div>
  );
}

/** Code: the Claude app's "Allow bypass permissions mode", shared with it (agent/bypass.ts), and Code sessions' own width. */
function CodeTab() {
  const allowed = useBypassAllowed();
  const width = useCodeWidth();
  const agents = useAgentConnections();
  useEffect(() => loadBypass(), []);
  return (
    <div className="flex flex-col divide-y">
      <Subsection
        title="Agents"
        description="Relay runs Claude Code, Codex and Gemini (through Antigravity CLI) on this PC, each with its own sign-in and plan limits."
        action={
          <Button variant="outline" size="sm" className="shrink-0" disabled={agents.loading} onClick={() => void agents.reload()}>
            {agents.loading ? <Spinner /> : <IconRefresh />}
            Refresh
          </Button>
        }
      >
        <AgentConnections list={agents.list} error={agents.error} />
      </Subsection>
      <SettingRow
        title="Allow bypass permissions mode"
        description="Adds Bypass permissions to the Mode menu, where Claude never asks before running commands or changing files. This is the Claude app's own setting: turning it on here turns it on there too."
      >
        <Switch checked={allowed} onCheckedChange={(on) => void setBypassAllowed(on)} aria-label="Allow bypass permissions mode" />
      </SettingRow>
      <SettingRow title="Conversation width" description="How wide messages and the message box can grow in Code sessions. In a wider window they stay centred.">
        <WidthSelect value={width} onChange={setCodeWidth} />
      </SettingRow>
    </div>
  );
}

/** A short number box; saves (clamped to its range) on Enter, leaving it, or a step arrow. The number is centred; the arrows (Tabler chevrons) show on hover or focus. */
function NumberField({ label, value, min, max, onCommit }: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const save = (n: number) => {
    const next = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : value;
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  const commit = () => save(text.trim() ? Number(text) : value);
  const step = (by: number) => save((text.trim() ? Number(text) : value) + by);
  const arrow = (by: number, name: string, Icon: typeof IconChevronUp) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${name} ${label.toLowerCase()}`}
      // Keep focus in the field, so typing carries on after a click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => step(by)}
      className="flex h-4 w-5 items-center justify-center rounded-[3px] text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground"
    >
      <Icon className="size-3.5" />
    </button>
  );
  return (
    <div className="group/number relative w-24">
      <Input
        aria-label={label}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            step(e.key === "ArrowUp" ? 1 : -1);
          }
        }}
        className="text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <div className="absolute inset-y-0 right-1 flex flex-col items-center justify-center opacity-0 transition-opacity group-focus-within/number:opacity-100 group-hover/number:opacity-100">
        {arrow(1, "Increase", IconChevronUp)}
        {arrow(-1, "Decrease", IconChevronDown)}
      </div>
    </div>
  );
}

const LABELS = ["Personal", "Work", "School"];

/** Google Calendar's own palette, so a colour picked here also looks at home in Google. */
const CALENDAR_COLORS = [
  "#d50000", "#e67c73", "#f4511e", "#f6bf26", "#33b679", "#0b8043",
  "#039be5", "#3f51b5", "#7986cb", "#8e24aa", "#616161", "#a79b8e",
];

function AccountsTab({ accounts, onChanged, onSignIn, signingIn }: {
  accounts: Account[];
  onChanged: () => void;
  onSignIn: (p: Provider) => void;
  signingIn: Provider | null;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          {accounts.length
            ? "Mail and calendars from these accounts appear in Relay."
            : "No accounts yet. Add one to start seeing your mail."}
        </p>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" disabled={!!signingIn}>
              <IconPlus />
              {signingIn ? "Waiting for sign-in…" : "Add account"}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem onSelect={() => onSignIn("google")}>
              <IconMail />
              <div className="flex flex-col">
                <span>Google</span>
                <span className="text-xs text-muted-foreground">Gmail and Google Workspace</span>
              </div>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSignIn("microsoft")}>
              <IconMail />
              <div className="flex flex-col">
                <span>Microsoft</span>
                <span className="text-xs text-muted-foreground">Outlook.com, work and school</span>
              </div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {accounts.length > 0 && (
        <div className="flex flex-col divide-y">
          {accounts.map((a) => (
            <AccountRow key={a.id} account={a} onChanged={onChanged} onReconnect={onSignIn} />
          ))}
        </div>
      )}
      <TelegramAccountRow divided={accounts.length > 0} />
    </div>
  );
}

/** Telegram, once you're signed in: who you are, and signing out (it isn't a mail account). */
function TelegramAccountRow({ divided }: { divided: boolean }) {
  const tg = useTelegram();
  const me = tg.status?.stage === "ready" ? tg.status.me : null;
  if (tg.status?.stage !== "ready") return null;
  const signOut = async () => {
    try {
      setTelegramStatus(await api.telegram.signOut());
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className={cn("flex items-center gap-3 py-3", divided && "border-t")}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{me?.name ?? "Telegram"}</div>
        <div className="truncate text-xs text-muted-foreground">
          Telegram{me && ` · ${me.username ? `@${me.username}` : (me.phone ?? "")}`}
        </div>
      </div>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm">
            <IconLogout />
            Sign Out
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of Telegram?</AlertDialogTitle>
            <AlertDialogDescription>
              Relay is removed from your Telegram devices and forgets its copy of your chats. Your chats stay in
              Telegram, and your API ID is kept so signing in again only needs your phone number.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void signOut()}>
              Sign out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AccountRow({ account: a, onChanged, onReconnect }: {
  account: Account;
  onChanged: () => void;
  onReconnect: (p: Provider) => void;
}) {
  const [color, setColor] = useState(a.color);
  const labels = LABELS.includes(a.label) ? LABELS : [...LABELS, a.label];

  const update = async (label: string, nextColor: string) => {
    try {
      await api.updateAccount(a.id, label, nextColor);
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  // The picker reports every drag step; save once it settles.
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const pickColor = (next: string) => {
    setColor(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => next.toLowerCase() !== a.color.toLowerCase() && void update(a.label, next), 300);
  };

  const remove = async () => {
    try {
      await api.removeAccount(a.id);
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <div className="flex items-center gap-3 py-3">
      <ColorPicker label="Account color" value={color} onChange={pickColor} presets={accountColors()} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{a.email}</div>
        <div className="truncate text-xs text-muted-foreground">
          {a.provider === "google" ? "Gmail" : "Microsoft"} · synced {relativeTime(a.lastSync)}
          {a.lastError && <span className="text-destructive"> · {a.lastError}</span>}
        </div>
      </div>
      <Select value={a.label} onValueChange={(label) => update(label, color)}>
        <SelectTrigger size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {labels.map((l) => (
            <SelectItem key={l} value={l}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button variant="outline" size="sm" onClick={() => onReconnect(a.provider)}>
        <IconLogin2 />
        Sign in again
      </Button>
      <AlertDialog>
        <Tip label="Remove account" align="end">
          <AlertDialogTrigger asChild>
            <Button variant="destructive" size="icon-sm">
              <IconTrash />
              <span className="sr-only">Remove account</span>
            </Button>
          </AlertDialogTrigger>
        </Tip>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {a.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              Your mail stays in the account. Relay only deletes its local copy and sign-in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function UpdatesTab() {
  const u = useUpdater();
  const appIcon = useAppIcon();
  const s = u.status;
  const busy = s.kind === "checking" || s.kind === "downloading" || s.kind === "installing";
  const checked = u.checkedAt ? `Checked ${relativeTime(u.checkedAt)}` : null;
  const clis = Object.values(u.clis).map((c) => c.status.kind);
  const checking = s.kind === "checking" || clis.includes("checking");

  return (
    <div className="flex flex-col">
      <div className="rounded-xl border">
        <div className="flex items-center gap-4 p-4">
          <img src={appIcon} alt="" className="size-11 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Relay</div>
            <div className="text-sm text-muted-foreground">
              {u.version ? `Version ${u.version}` : "Version …"}
              {!isTauri && " · preview"}
            </div>
          </div>
          <Button
            variant="outline"
            disabled={busy || checking || clis.includes("updating")}
            onClick={() => void checkEverything()}
          >
            {checking ? <Spinner /> : <IconRefresh />}
            Check for updates
          </Button>
        </div>
        <Separator />
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={s.kind === "downloading" ? "downloading" : s.kind}
            className="flex min-h-16 items-center gap-3 px-4 py-3.5"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={quick}
          >
            {s.kind === "idle" && <UpdateLine muted>Relay hasn't checked for updates since it started.</UpdateLine>}
            {s.kind === "checking" && <UpdateLine muted>Checking for updates…</UpdateLine>}
            {s.kind === "current" && (
              <UpdateLine icon={<IconCircleCheck className="text-success" />} detail={checked}>
                Relay is up to date
              </UpdateLine>
            )}
            {s.kind === "error" && (
              <UpdateLine icon={<IconAlertCircle className="text-destructive" />} detail={checked}>
                {s.message}
              </UpdateLine>
            )}
            {s.kind === "available" && (
              <>
                <UpdateLine icon={<IconDownload className="text-primary" />} detail={s.notes ?? checked}>
                  Relay {s.version} is available
                </UpdateLine>
                <Button className="shrink-0" onClick={() => void installUpdate()}>
                  Update and restart
                </Button>
              </>
            )}
            {s.kind === "downloading" && (
              <div className="flex flex-1 flex-col gap-2">
                <div className="flex justify-between text-sm">
                  <span>Downloading Relay {s.version}…</span>
                  <span className="text-muted-foreground tabular-nums">
                    {s.progress === null ? "" : `${Math.round(s.progress * 100)}%`}
                  </span>
                </div>
                <Progress value={(s.progress ?? 0) * 100} />
              </div>
            )}
            {s.kind === "installing" && (
              <UpdateLine icon={<Spinner />}>Installing Relay {s.version}. Relay will restart on its own.</UpdateLine>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
      <CliCard cli="claude" />
      <CliCard cli="codex" />
      <div className="mt-6 flex flex-col divide-y">
        <SettingRow
          title="Check for updates automatically"
          description="Relay, Claude Code CLI and Codex CLI, when Relay starts and every few hours. Nothing installs until you choose Update."
        >
          <Switch checked={u.auto} onCheckedChange={setAutoUpdate} aria-label="Check for updates automatically" />
        </SettingRow>
      </div>
    </div>
  );
}

/** One CLI's version, and its update when there is one. */
function CliCard({ cli }: { cli: AgentCli }) {
  const { installed, status: c, checkedAt } = useUpdater().clis[cli];
  const name = CLI_NAMES[cli];
  const checked = checkedAt ? `Checked ${relativeTime(checkedAt)}` : null;
  return (
    <div className="mt-4 rounded-xl border">
      <div className="flex items-center gap-4 p-4">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted">
          <ProviderIcon provider={AGENTS[cli].maker} className="size-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{name}</div>
          <div className="text-sm text-muted-foreground">
            {installed ? `Version ${installed}` : c.kind === "missing" ? "Not installed" : "Version …"}
          </div>
        </div>
      </div>
      <Separator />
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={c.kind}
          className="flex min-h-16 items-center gap-3 px-4 py-3.5"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={quick}
        >
          {c.kind === "idle" && <UpdateLine muted>Relay hasn't checked {name} since it started.</UpdateLine>}
          {c.kind === "checking" && <UpdateLine muted>Checking for updates…</UpdateLine>}
          {c.kind === "missing" &&
            (cli === "claude" ? (
              <UpdateLine icon={<IconAlertCircle className="text-destructive" />} detail="The Code page explains how to install it.">
                {name} isn't installed
              </UpdateLine>
            ) : (
              <UpdateLine muted>Install it to use Codex on the Code page.</UpdateLine>
            ))}
          {c.kind === "elsewhere" && (
            <UpdateLine muted>
              {c.by === "app" ? "Comes with the Codex app and updates with it." : "Relay can't update this copy. Update it the way you installed it."}
            </UpdateLine>
          )}
          {c.kind === "current" && (
            <UpdateLine icon={<IconCircleCheck className="text-success" />} detail={checked}>
              {name} is up to date
            </UpdateLine>
          )}
          {c.kind === "error" && (
            <UpdateLine icon={<IconAlertCircle className="text-destructive" />} detail={checked}>
              {c.message}
            </UpdateLine>
          )}
          {c.kind === "available" && (
            <>
              <UpdateLine
                icon={<IconDownload className="text-primary" />}
                detail="Sessions already open keep the old version until they restart."
              >
                {name} {c.latest} is available
              </UpdateLine>
              <Button className="shrink-0" onClick={() => void installCliUpdate(cli)}>
                Update
              </Button>
            </>
          )}
          {c.kind === "updating" && <UpdateLine icon={<Spinner />}>Updating {name} to {c.latest}…</UpdateLine>}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function UpdateLine({ icon, detail, muted, children }: {
  icon?: React.ReactNode;
  detail?: string | null;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3 [&>svg]:mt-px [&>svg]:size-5 [&>svg]:shrink-0">
      {icon}
      <div className="min-w-0">
        <div className={cn("text-sm", muted ? "text-muted-foreground" : "font-medium")}>{children}</div>
        {detail && <div className="text-sm whitespace-pre-line text-muted-foreground">{detail}</div>}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h2 className="text-lg font-semibold">{children}</h2>
      <Separator className="mt-4" />
    </div>
  );
}

/** A labelled setting: title and description on the left, the control on the right (or below). */
function SettingRow({ title, description, children, stacked }: {
  title: string;
  description: string;
  children: React.ReactNode;
  stacked?: boolean;
}) {
  return (
    // Every row shares one control column, so the text wraps at the same width and controls line up
    // on the right edge. Text boxes use FIELD_WIDTH; dropdowns fit their selected option.
    <div className={cn("py-5 first:pt-0", stacked ? "flex flex-col gap-4" : "grid grid-cols-[minmax(0,1fr)_16rem] items-center gap-12")}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs leading-snug text-muted-foreground">{description}</div>
      </div>
      {stacked ? children : <div className="flex min-w-0 justify-end">{children}</div>}
    </div>
  );
}

/** The one width for text boxes in setting rows, so they match across Settings. */
const FIELD_WIDTH = "w-48";

const THEMES = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "mixed", label: "Mixed" },
] as const;

const PREVIEW = {
  light: { window: "#f4f4f5", card: "#ffffff", line: "#d4d4d8", soft: "#e4e4e7" },
  dark: { window: "#1d1d20", card: "#2a2a2e", line: "#4a4a52", soft: "#38383d" },
};

/** A tiny drawing of Relay (title bar, sidebar, framed list) in light or dark colours. */
function MiniRelay({ mode }: { mode: "light" | "dark" }) {
  const c = PREVIEW[mode];
  const line = (w: string, color = c.line) => <span className="block h-1 rounded-full" style={{ width: w, backgroundColor: color }} />;
  return (
    <span className="absolute inset-0 flex flex-col gap-1.5 p-2.5" style={{ backgroundColor: c.window }}>
      <span className="flex items-center gap-1">
        <span className="size-1.5 rounded-[2px] bg-primary" />
        {line("18%")}
        <span className="ml-auto flex gap-1">
          {line("6px")}
          {line("6px")}
          {line("6px")}
        </span>
      </span>
      <span className="flex min-h-0 flex-1 gap-1.5">
        <span className="flex w-[26%] flex-col gap-1.5 pt-1">
          {line("80%")}
          {line("60%", c.soft)}
          {line("70%", c.soft)}
          {line("50%", c.soft)}
        </span>
        <span className="flex flex-1 flex-col gap-1.5 rounded-md p-1.5" style={{ backgroundColor: c.card }}>
          {[0, 1, 2].map((i) => (
            <span key={i} className="flex items-center gap-1">
              <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: i === 0 ? "var(--brand)" : c.line }} />
              <span className="flex flex-1 flex-col gap-0.5">
                {line(i === 1 ? "55%" : "70%")}
                {line(i === 2 ? "40%" : "85%", c.soft)}
              </span>
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

function ThemeCard({ id, label, selected, onSelect }: {
  id: (typeof THEMES)[number]["id"];
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected} className="group flex flex-col gap-2 text-left outline-none">
      <span
        className={cn(
          "relative block aspect-[16/10] overflow-hidden rounded-xl border transition-[border-color,box-shadow] duration-200 ease-(--ease-out-soft)",
          selected ? "border-primary ring-1 ring-primary" : "group-hover:border-border-strong",
        )}
      >
        {id === "dark" ? <MiniRelay mode="dark" /> : <MiniRelay mode="light" />}
        {id === "mixed" && (
          // Half light, half dark.
          <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
            <MiniRelay mode="dark" />
          </span>
        )}
        <AnimatePresence initial={false}>
          {selected && (
            <motion.span
              data-icon="sm"
              className="absolute right-2 bottom-2 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm [&_svg]:size-3.5"
              initial={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.5, opacity: 0 }}
              transition={quick}
            >
              <IconCheck />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <span className="text-sm">{label}</span>
    </button>
  );
}

/** The corner shape of each app icon: a circular radius as a fraction of its size, or the
 *  exponent of the squircle (|x|^n + |y|^n = 1) its artwork is drawn on. */
const APP_ICON_SHAPE = { relay: { radius: 0.23 }, terminal: { n: 4.4 }, command: { n: 5.2 } } as const;

/** Centre line of an outline drawn `gap`px outside an `iconSize`px icon of the given shape, in a
 *  viewBox just big enough for it (stroke width 2), so it follows the icon's corners at an even distance. */
function iconOutlinePath(id: AppIconId, iconSize: number, gap: number): string {
  const shape = APP_ICON_SHAPE[id];
  const half = iconSize / 2 + gap;
  const c = half + 1;
  if ("radius" in shape) {
    // A rounded square: the outline's radius is the icon's plus the gap.
    const r = shape.radius * iconSize + gap;
    return `M${c - half + r} ${c - half}H${c + half - r}A${r} ${r} 0 0 1 ${c + half} ${c - half + r}V${c + half - r}A${r} ${r} 0 0 1 ${c + half - r} ${c + half}H${c - half + r}A${r} ${r} 0 0 1 ${c - half} ${c + half - r}V${c - half + r}A${r} ${r} 0 0 1 ${c - half + r} ${c - half}Z`;
  }
  const points: string[] = [];
  for (let i = 0; i < 128; i++) {
    const t = (i / 128) * Math.PI * 2;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const x = c + half * Math.sign(cos) * Math.abs(cos) ** (2 / shape.n);
    const y = c + half * Math.sign(sin) * Math.abs(sin) ** (2 / shape.n);
    points.push(`${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return points.join("") + "Z";
}

function AppearanceTab() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const prefs = useAppearance();
  const current = theme ?? "mixed";
  const font = FONTS.find((x) => x.id === prefs.font);
  const missingFont = font?.needs && !isFontInstalled(font.needs) ? font : null;

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Theme" description="Choose how Relay looks." stacked>
        <div className="grid grid-cols-3 gap-4">
          {THEMES.map((t) => (
            <ThemeCard key={t.id} id={t.id} label={t.label} selected={current === t.id} onSelect={() => setTheme(t.id)} />
          ))}
        </div>
      </SettingRow>
      <SettingRow title="Accent color" description="Used for buttons, selections and focus.">
        <div className="flex shrink-0 items-center gap-2.5">
          {ACCENTS.map((a) => {
            const color = resolvedTheme === "dark" ? a.dark : a.light;
            const selected = prefs.accent === a.id;
            return (
              <Tooltip key={a.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={a.label}
                    aria-pressed={selected}
                    onClick={() => setAppearance({ accent: a.id })}
                    className="size-6 rounded-full transition-[box-shadow,scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-110 focus-visible:scale-110"
                    style={{
                      backgroundColor: color,
                      boxShadow: selected ? `0 0 0 2px var(--background), 0 0 0 3.5px ${color}` : undefined,
                    }}
                  />
                </TooltipTrigger>
                <TooltipContent>{a.label}</TooltipContent>
              </Tooltip>
            );
          })}
          <CustomAccentSwatch
            value={prefs.customAccent}
            selected={prefs.accent === CUSTOM_ACCENT}
            dark={resolvedTheme === "dark"}
          />
        </div>
      </SettingRow>
      <SettingRow
        title="App icon"
        description="Shown in the title bar and on the taskbar. The installer and shortcuts always use the Terminal icon."
      >
        <div className="flex shrink-0 items-center gap-1">
          {APP_ICONS.map((icon, i) => {
            const selected = prefs.appIcon === icon.id;
            return (
              <Tooltip key={icon.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={icon.label}
                    aria-pressed={selected}
                    onClick={() => setAppearance({ appIcon: icon.id })}
                    className="group relative p-1 transition-[scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-105"
                  >
                    <img src={appIconSrc(icon.id)} alt="" draggable={false} className="size-10" />
                    {/* The outline follows the icon's own corner shape, 3px out from it. */}
                    <svg viewBox="0 0 48 48" fill="none" strokeWidth="2" aria-hidden className={cn("pointer-events-none absolute inset-0 size-full transition-[stroke] duration-200", selected ? "stroke-primary" : "stroke-transparent")}>
                      <path d={iconOutlinePath(icon.id, 40, 3)} />
                    </svg>
                  </button>
                </TooltipTrigger>
                <TooltipContent align={i === APP_ICONS.length - 1 ? "end" : "center"}>{icon.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </SettingRow>
      <SettingRow
        title="Font style"
        description={
          missingFont
            ? `${missingFont.label} isn't installed on this PC, so Geist is used. Install it from developer.apple.com/fonts.`
            : "The typeface used across the app."
        }
      >
        <div className="flex shrink-0 items-center gap-1">
          {FONTS.map((font, i) => {
            const selected = prefs.font === font.id;
            return (
              <Tooltip key={font.id}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={font.label}
                    aria-pressed={selected}
                    onClick={() => setAppearance({ font: font.id })}
                    // The sample keeps its colour under the pointer: the accent when chosen, grey otherwise.
                    className={cn(
                      "h-10 w-12 px-0 text-xl font-normal",
                      selected ? "text-primary hover:text-primary" : "text-muted-foreground hover:text-muted-foreground",
                    )}
                    style={{ fontFamily: font.family }}
                  >
                    Ag
                  </Button>
                </TooltipTrigger>
                <TooltipContent align={i === FONTS.length - 1 ? "end" : "center"}>{font.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </SettingRow>
      <SettingRow title="Gradient buttons" description="How Add Bookmark looks: white text on a deeper blue, or navy text on a paler one.">
        <PillTabs id="gradient-look" value={prefs.gradientLook} items={GRADIENT_LOOKS} onChange={(gradientLook) => setAppearance({ gradientLook })} />
      </SettingRow>
      <SettingRow title="Notification position" description="Where Relay's pop-up notifications appear.">
        <div className="flex items-center gap-2">
          <Select value={prefs.toastPosition} onValueChange={(v) => setAppearance({ toastPosition: v as ToastPosition })}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TOAST_POSITIONS.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={testToast}>
            Test
          </Button>
        </div>
      </SettingRow>
      <SettingRow title="Sound effects" description="Play a sound with the glow when you add a task or complete one on the board.">
        <div className="flex shrink-0 items-center gap-2">
          <Switch checked={prefs.sounds} onCheckedChange={(on) => setAppearance({ sounds: on })} aria-label="Sound effects" />
          <Button variant="outline" onClick={() => playShockwave(true)}>
            Test
          </Button>
        </div>
      </SettingRow>
    </div>
  );
}

const RAINBOW = "conic-gradient(#f44 0deg, #fb3 60deg, #4d6 120deg, #3cf 180deg, #46f 240deg, #c4f 300deg, #f44 360deg)";

/** The third accent swatch: a rainbow ring around the picked colour that opens Relay's colour
 *  picker. Clicking it also switches back to the last picked colour. */
function CustomAccentSwatch({ value, selected, dark }: { value: string; selected: boolean; dark: boolean }) {
  const color = value ? (dark ? customAccent(value).dark : value) : "";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex">
          <ColorPicker
            label="Custom color"
            value={value || ACCENTS[0].light}
            onChange={(hex) => setAppearance({ accent: CUSTOM_ACCENT, customAccent: hex })}
            trigger={
              <button
                type="button"
                aria-label="Custom color"
                className="relative flex size-6 items-center justify-center rounded-full transition-[box-shadow,scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-110 focus-visible:scale-110"
                style={{
                  background: RAINBOW,
                  boxShadow: selected && color ? `0 0 0 2px var(--background), 0 0 0 3.5px ${color}` : undefined,
                }}
                onClick={() => {
                  if (value && !selected) setAppearance({ accent: CUSTOM_ACCENT });
                }}
              >
                {color && <span className="size-3.5 rounded-full ring-2 ring-background" style={{ backgroundColor: color }} />}
              </button>
            }
          />
        </span>
      </TooltipTrigger>
      <TooltipContent align="end">Custom</TooltipContent>
    </Tooltip>
  );
}

function ShortcutsTab() {
  const overrides = useShortcutBindings();
  const groups = [...new Set(SHORTCUTS.map((d) => d.group))];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        <p className="flex-1 text-sm text-muted-foreground">
          Click a shortcut, then press the new key. <span className="whitespace-nowrap">Esc cancels</span>,{" "}
          <span className="whitespace-nowrap">Backspace removes it.</span>
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={Object.keys(overrides).length === 0}
          onClick={() =>
            void resetAllBindings().catch((e) => toast.error(errorText(e)))
          }
        >
          <IconRestore />
          Reset all
        </Button>
      </div>
      {groups.map((g) => (
        <section key={g}>
          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{g}</h3>
          <div className="divide-y rounded-lg border">
            {SHORTCUTS.filter((d) => d.group === g).map((d) => (
              <ShortcutRow key={d.id} def={d} />
            ))}
          </div>
        </section>
      ))}
      <section>
        <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Built in</h3>
        <div className="divide-y rounded-lg border">
          {FIXED_SHORTCUTS.map((x) => (
            <div key={x.label} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
              <span className="flex-1 text-sm">{x.label}</span>
              <ShortcutKbd keys={x.key} />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** One action: its name, any always-on extra keys, and a button that records a new key. */
function ShortcutRow({ def }: { def: ShortcutDef }) {
  useShortcutBindings();
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = bindingOf(def.id);

  useEffect(() => {
    setRecordingShortcut(recording);
    if (!recording) setProblem(null);
    return () => setRecordingShortcut(false);
  }, [recording]);

  const save = async (k: string) => {
    try {
      await setBinding(def.id, k);
      setRecording(false);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording || e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return setRecording(false);
    if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) return void save("");
    const k = eventToKey(e.nativeEvent);
    if (!k) return; // a modifier on its own: wait for the rest of the combination
    const why = bindingProblem(def.id, k);
    if (why) setProblem(why);
    else void save(k);
  };

  return (
    <div className="flex min-h-12 items-center gap-3 px-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm">{def.label}</div>
        {recording && problem && <div className="text-xs text-destructive">{problem}</div>}
      </div>
      {isCustomized(def.id) && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="icon-sm" onClick={() => void resetBinding(def.id)}>
              <IconArrowBackUp />
              <span className="sr-only">Reset</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reset to {keyText(def.key) || "none"}</TooltipContent>
        </Tooltip>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`${def.label}: ${keyText(key) || "not set"}. Click to change.`}
        onClick={() => setRecording(true)}
        onBlur={() => setRecording(false)}
        onKeyDown={onKeyDown}
        className={cn(
          "font-normal",
          recording && "border-ring ring-1 ring-ring hover:border-ring",
        )}
      >
        {recording ? (
          <span className="animate-pulse text-xs text-muted-foreground">Press a key…</span>
        ) : key ? (
          <ShortcutKbd id={def.id} />
        ) : (
          <span className="text-xs text-muted-foreground">Not set</span>
        )}
      </Button>
    </div>
  );
}

// Each click of "Test" shows the next kind of notification, so every icon can be previewed.
const TEST_TOASTS = [
  () => toast.success("Test notification", { description: "This is how a success looks." }),
  () => toast.info("Test notification", { description: "This is how info looks." }),
  () => toast.warning("Test notification", { description: "This is how a warning looks." }),
  () => toast.error("Test notification", { description: "This is how an error looks." }),
  () => {
    const id = toast.loading("Test notification", { description: "This is how loading looks." });
    setTimeout(() => toast.success("Test notification", { id, description: "Loading finished." }), 2000);
  },
];
let nextTest = 0;
function testToast() {
  TEST_TOASTS[nextTest]();
  nextTest = (nextTest + 1) % TEST_TOASTS.length;
}
