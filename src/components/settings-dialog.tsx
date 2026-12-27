import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";
import { queueDelete, usePendingDeletes } from "@/lib/undo-delete";
import { AnimatePresence, motion } from "motion/react";
import {
  IconArrowBackUp,
  IconCheck,
  IconBookmark,
  IconBrandGoogle,
  IconWorld,
  IconChecklist,
  IconMessages,
  IconPhoto,
  IconKeyboard,
  IconLogin2,
  IconPalette,
  IconPencil,
  IconPlus,
  IconAlertCircle,
  IconBan,
  IconBell,
  IconCircleCheck,
  IconDownload,
  IconRefresh,
  IconRefreshDot,
  IconRestore,
  IconSettings,
  IconSmartHome,
  IconTerminal2,
  IconHistory,
  IconRobot,
  IconShieldLock,
  IconTrash,
  IconVault,
} from "@tabler/icons-react";
import { IconSwap } from "@/components/icon-swap";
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
import { GradientButton } from "@/components/ui/gradient-button";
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
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { PillTabs } from "@/components/mail-list";
import { FOLD, RowChevron } from "@/components/sidebar-row";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsList } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MailWindow } from "@/components/mail-window";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { quick, smooth } from "@/lib/motion";
import {
  ACCENTS,
  CUSTOM_ACCENT,
  customAccent,
  FONTS,
  GRADIENT_LOOKS,
  isFontInstalled,
  FROST_BLURS,
  FROST_TINT,
  setAppearance,
  TOAST_POSITIONS,
  type ToastPosition,
  useAppearance,
} from "@/appearance";
import { holdFrost, showFrost, useFrostBlock } from "@/frost";
import { HALO_OFF, HALO_PALETTES, setHaloPalette, useHaloPalette } from "@/halo";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { ColorPicker } from "@/components/color-picker";
import { Progress } from "@/components/ui/progress";
import { ValueSlider } from "@/components/ui/value-slider";
import { Switch } from "@/components/ui/switch";
import { playShockwave } from "@/lib/sfx";
import { setNotifications, testNotification, useNotificationPrefs } from "@/notifications";
import { checkForUpdates, installUpdate, setAutoUpdate, useUpdater } from "@/updater";
import { ProviderConnections } from "@/components/code/provider-connections";
import { UpdateLine } from "@/components/update-line";
import appIcon from "../../app-icon.svg";
import { api, errorText, isTauri } from "@/api";
import type { HistoryConfig } from "@/types";
import { clearSiteColors, TINTS, useTintMode, setTintMode, type TintMode } from "@/browser/site-color";
import { forgetClosed } from "@/browser/closed-tabs";
import { clearBrowserSession } from "@/browser/session";
import { setTitleOnly, useTitleOnly } from "@/browser/bar";
import { useDefaultBrowser } from "@/browser/default-browser";
import { DefaultBrowserCard } from "@/components/browser/default-browser-card";
import { TelegramCard } from "@/components/chats/telegram-card";
import { LINK_TARGETS, setLinkTarget, useLinkTarget, type LinkTarget } from "@/browser/links";
import { MIDDLE_CLICKS, setMiddleClick, useMiddleClick, type MiddleClick } from "@/browser/middle-click";
import { setSleepTimes, SLEEP_OPTIONS, UNLOAD_OPTIONS, useSleepTimes } from "@/browser/store";
import { setTrackingLevel, TRACKING_LEVELS, useTrackingLevel, type TrackingLevel } from "@/browser/tracking";
import { setYoutubeTheater, useYoutubeTheater } from "@/browser/youtube";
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
import type { Account, CalendarInfo, Config, TasksConfig } from "@/types";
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
import { saveBookmarksAppearance, useBookmarks } from "@/bookmarks/store";
import { BOOKMARK_TILE_SIZES, type BookmarksConfig } from "@/bookmarks/types";
import { chooseBanner } from "@/components/home/home-banner";
import { Tip } from "@/components/tip";
import { SectionTitle } from "@/components/section-title";

interface Props {
  accounts: Account[];
  onClose: () => void;
  onAccountsChanged: () => void;
  /** Starts a sign-in to add an account, or to sign one in again. */
  onSignIn: () => void;
  /** Leaves Settings for the Chats page, where signing in to Telegram is. */
  onOpenChats: () => void;
  signingIn: boolean;
  /** Section to open on; otherwise the first (or Google before any account is added). */
  initialSection?: SettingsSection;
}

/**
 * Settings pages, grouped by what they're about: Relay itself; Browser and Code, big enough for groups of
 * their own; the accounts you sign in to, each page with its accounts, their sign-in and their options; and
 * the rest of the app.
 */
const SECTIONS = [
  { id: "appearance", group: "Relay", label: "Appearance", icon: IconPalette },
  { id: "notifications", group: "Relay", label: "Notifications", icon: IconBell },
  { id: "shortcuts", group: "Relay", label: "Shortcuts", icon: IconKeyboard },
  { id: "updates", group: "Relay", label: "Updates", icon: IconRefreshDot },
  { id: "browser", group: "Browser", label: "General", icon: IconWorld },
  { id: "browser-privacy", group: "Browser", label: "Privacy", icon: IconShieldLock },
  { id: "browser-history", group: "Browser", label: "History", icon: IconHistory },
  { id: "code", group: "Code", label: "General", icon: IconTerminal2 },
  { id: "code-providers", group: "Code", label: "Providers", icon: IconRobot },
  { id: "google", group: "Accounts", label: "Google", icon: IconBrandGoogle },
  { id: "calendar", group: "Accounts", label: "Calendar", icon: CalendarIcon },
  { id: "chats", group: "Accounts", label: "Chats", icon: IconMessages },
  { id: "home", group: "Features", label: "Home", icon: IconSmartHome },
  { id: "tasks", group: "Features", label: "Tasks", icon: IconChecklist },
  { id: "bookmarks", group: "Features", label: "Bookmarks", icon: IconBookmark },
  { id: "obsidian", group: "Features", label: "Obsidian", icon: IconVault },
] as const;
const GROUPS = [...new Set(SECTIONS.map((x) => x.group))];
export type SettingsSection = (typeof SECTIONS)[number]["id"];
type Section = SettingsSection;

/** Brings the selected section into view in the list: a link or a notification can open one that's scrolled away. */
const showInList = (tab: HTMLElement | null) => tab?.scrollIntoView({ block: "nearest" });

export function SettingsDialog({ accounts, onClose, onAccountsChanged, onSignIn, onOpenChats, signingIn, initialSection }: Props) {
  const [section, setSection] = useState<Section>(initialSection ?? (accounts.length ? SECTIONS[0].id : "google"));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <MailWindow
        className="h-[min(90svh,54rem)] sm:max-w-5xl"
        // The menus' edge in place of the frame's ring: their rim and, in dark, the dark outline just outside it
        // (the groove's colour is the same black).
        frameClassName="border border-(--menu-rim) shadow-none! dark:shadow-[0_0_0_1px_var(--menu-groove)]!"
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
            <span className="truncate px-1.5 text-xs text-muted-foreground">
              Settings save automatically
            </span>
            <GradientButton className="ml-auto" onClick={onClose}>
              Done
            </GradientButton>
          </>
        }
      >
        <DialogDescription className="sr-only">Manage accounts, the Obsidian vault, features, appearance, keyboard shortcuts and updates.</DialogDescription>
        <Tabs
          value={section}
          onValueChange={(v) => setSection(v as Section)}
          orientation="vertical"
          className="min-h-0 flex-1 gap-0"
        >
          {/* No scroll bar, as in the app sidebar: the rows fade out at an edge with more past it. The
              outer half of the top and bottom padding stays put rather than scrolling, so they're gone just
              before the frame's border. */}
          <ScrollArea hideScrollbar className="h-full w-48 shrink-0 py-1" viewportClassName="fade-scroll px-2 py-1 [--fade-size:--spacing(4)]">
          <TabsList className="hover-pill-host not-dark:[--sidebar-accent:var(--tint-hover)] relative isolate min-h-full w-full items-stretch justify-start gap-0.5 rounded-none bg-transparent p-0">
            {/* The app sidebar's own rows and hover fill, so the two always look and behave alike. In light the
                panel is white, not the sidebar's grey, so the fill is the same step off white. */}
            <SidebarHoverPill active='[aria-selected="true"]' />
            {GROUPS.map((group, i) => (
              <Fragment key={group}>
                {/* A small heading over each group, dimmer than the rows. */}
                <span className={cn("px-3 pb-1 text-xs font-medium text-muted-foreground/70 dark:text-muted-foreground/60", i > 0 ? "pt-4" : "pt-1")}>
                  {group}
                </span>
                <SidebarMenu role="presentation">
                  {SECTIONS.filter((x) => x.group === group).map((x) => (
                    <SidebarMenuItem key={x.id} role="presentation">
                      <TabsPrimitive.Trigger
                        asChild
                        ref={x.id === section ? showInList : undefined}
                        value={x.id}
                        // Browser and Code each have a General page.
                        aria-label={x.label === "General" ? `${x.group}: General` : undefined}
                      >
                        <SidebarMenuButton isActive={x.id === section} className="scroll-my-8 px-3">
                          <x.icon />
                          {x.label}
                        </SidebarMenuButton>
                      </TabsPrimitive.Trigger>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </Fragment>
            ))}
          </TabsList>
          </ScrollArea>
          <div aria-hidden className="menu-divider-upright menu-divider-strong shrink-0 self-stretch" />
          {/* Radix wraps the content in a `display: table` box that grows to fit unbroken text
              (a long path) instead of truncating it; a block keeps it to the pane's width.
              Fades at its top and bottom like the section list, with the same padding that stays put. */}
          <ScrollArea className="min-h-0 min-w-0 flex-1 py-1 [&_[data-slot=scroll-area-viewport]>div]:!block" viewportClassName="fade-scroll [--fade-size:--spacing(4)]">
          <div className="px-8 py-5">
            <TabsContent value="home">
              <SectionTitle>{SECTIONS.find((x) => x.id === "home")!.label}</SectionTitle>
              <HomeTab accounts={accounts} />
            </TabsContent>
            <TabsContent value="obsidian">
              <SectionTitle>{SECTIONS.find((x) => x.id === "obsidian")!.label}</SectionTitle>
              <ObsidianTab />
            </TabsContent>
            <TabsContent value="tasks">
              <SectionTitle>{SECTIONS.find((x) => x.id === "tasks")!.label}</SectionTitle>
              <TasksTab onVault={() => setSection("obsidian")} />
            </TabsContent>
            <TabsContent value="bookmarks">
              <SectionTitle>Bookmarks</SectionTitle>
              <BookmarksTab />
            </TabsContent>
            <TabsContent value="browser">
              <SectionTitle>{SECTIONS.find((x) => x.id === "browser")!.label}</SectionTitle>
              <BrowserTab />
            </TabsContent>
            <TabsContent value="browser-privacy">
              <SectionTitle>{SECTIONS.find((x) => x.id === "browser-privacy")!.label}</SectionTitle>
              <BrowserPrivacyTab />
            </TabsContent>
            <TabsContent value="browser-history">
              <SectionTitle>{SECTIONS.find((x) => x.id === "browser-history")!.label}</SectionTitle>
              <HistoryTab />
            </TabsContent>
            <TabsContent value="calendar">
              <SectionTitle action={<SyncCalendars />}>{SECTIONS.find((x) => x.id === "calendar")!.label}</SectionTitle>
              <CalendarTab accounts={accounts} onAccountsChanged={onAccountsChanged} onSignIn={onSignIn} />
            </TabsContent>
            <TabsContent value="google">
              <GoogleTab accounts={accounts} onChanged={onAccountsChanged} onSignIn={onSignIn} signingIn={signingIn} />
            </TabsContent>
            <TabsContent value="chats">
              <SectionTitle>{SECTIONS.find((x) => x.id === "chats")!.label}</SectionTitle>
              <ChatsTab onConnect={onOpenChats} />
            </TabsContent>
            <TabsContent value="code-providers">
              <ProviderConnections title={SECTIONS.find((x) => x.id === "code-providers")!.label} />
            </TabsContent>
            <TabsContent value="code">
              <SectionTitle>{SECTIONS.find((x) => x.id === "code")!.label}</SectionTitle>
              <CodeTab />
            </TabsContent>
            <TabsContent value="appearance">
              <SectionTitle>{SECTIONS.find((x) => x.id === "appearance")!.label}</SectionTitle>
              <AppearanceTab />
            </TabsContent>
            <TabsContent value="notifications">
              <SectionTitle>{SECTIONS.find((x) => x.id === "notifications")!.label}</SectionTitle>
              <NotificationsTab />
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
    saveDisplayName(value).catch((e) => toastError(e));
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
    saveTasksConfig(patch).catch((e) => toastError(e));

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
      <SettingRow title="Background" description="A picture across the top of Home, or a planet drawn in dots behind the whole page.">
        <Select value={cfg.homeBackground ?? "image"} onValueChange={(v) => void save({ homeBackground: v as TasksConfig["homeBackground"] })}>
          <SelectTrigger aria-label="Background"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="image">Image</SelectItem>
            <SelectItem value="planet">Planet</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      {/* Each background has its own settings: one set folds away as the other unfolds. */}
      <AnimatePresence initial={false}>
        {cfg.homeBackground === "planet" ? (
          <BackgroundOptions key="planet">
            <SettingRow title="Turning planet" description="The clouds drift slowly past, and storms flash inside them every few seconds.">
              <Switch checked={cfg.planetTurns} onCheckedChange={(on) => void save({ planetTurns: on })} aria-label="Turning planet" />
            </SettingRow>
            <SettingRow title="Twinkling stars" description="Some of the stars brighten and dim, and shooting stars streak by every few seconds.">
              <Switch checked={cfg.planetStars} onCheckedChange={(on) => void save({ planetStars: on })} aria-label="Twinkling stars" />
            </SettingRow>
            <SettingRow title="Sun follows the clock" description="It crosses Home from 6 AM to 6 PM, then a dimmer moon takes over. When off, the sun stays on the right.">
              <Switch checked={cfg.planetClock} onCheckedChange={(on) => void save({ planetClock: on })} aria-label="Sun follows the clock" />
            </SettingRow>
          </BackgroundOptions>
        ) : (
          <BackgroundOptions key="image">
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
          </BackgroundOptions>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The settings of one of Home's backgrounds. */
function BackgroundOptions({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      className="overflow-hidden"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={smooth}
    >
      {/* The first row isn't the page's first, so it keeps the padding SettingRow drops there. */}
      <div className="flex flex-col divide-y [&>:first-child]:pt-5">{children}</div>
    </motion.div>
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

/** The vault Tasks uses, and where in it the notes are. */
function ObsidianTab() {
  const t = useTasksState();
  const vaultPath = t.config?.vaultPath ?? "";

  if (!t.config) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Vault folder" description="Tasks reads and writes notes in this vault." stacked>
        <VaultPathField vaultPath={vaultPath} />
      </SettingRow>
      {vaultPath && (
        <Subsection title="Tasks" description="These come from the Tick plugin's settings in Obsidian.">
          {t.status === "error" ? (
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
            </dl>
          )}
        </Subsection>
      )}
    </div>
  );
}

/** On Tasks: which vault it uses, and the way to the page that sets it. */
function VaultLink({ vaultPath, onVault }: { vaultPath: string; onVault: () => void }) {
  return (
    <SettingRow title="Obsidian vault" description={vaultPath || "No vault chosen yet."}>
      <Button variant="outline" size="sm" onClick={onVault}>
        {vaultPath ? "Obsidian settings" : "Choose vault"}
      </Button>
    </SettingRow>
  );
}

/** Tasks: where Add as task puts new ones, and the glow and sound that mark one. */
function TasksTab({ onVault }: { onVault: () => void }) {
  const t = useTasks();
  const prefs = useAppearance();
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
      <VaultLink vaultPath={cfg.vaultPath} onVault={onVault} />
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
      <SettingRow title="Glow when adding a task" description="A halo of light sweeps up Home each time you add a task.">
        <HaloSwatches />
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
  const { snapshot, error, config } = useBookmarks();
  const failure = error ?? snapshot?.error;
  const update = (patch: Partial<BookmarksConfig>) => saveBookmarksAppearance(patch);

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Bookmarks folder" description={failure ?? snapshot?.collectionPath ?? "Loading…"}>
        <Button variant="outline" size="sm" disabled={!snapshot || !!failure}
          onClick={() => void api.openBookmarksFolder().catch((e) => toastError(e))}>
          Open folder
        </Button>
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
    </div>
  );
}

/** Checks every calendar now, rather than at the next check. */
function SyncCalendars() {
  const { status, syncing } = useCalendars();
  return (
    <Tip label="Sync now" align="end">
      <Button
        variant="outline"
        size="icon-sm"
        aria-label="Sync now"
        disabled={status === "loading" || syncing}
        onClick={() => void syncCalendars().catch((e) => toastError(e))}
      >
        <IconSwap>{syncing ? <Spinner /> : <IconRefresh />}</IconSwap>
      </Button>
    </Tip>
  );
}

/** Calendars: which show, their colors, and where new events go. */
function CalendarTab({ accounts, onAccountsChanged, onSignIn }: {
  accounts: Account[];
  onAccountsChanged: () => void;
  onSignIn: () => void;
}) {
  const cal = useCalendars();
  const pendingDeletes = usePendingDeletes();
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
  const feeds = cal.calendars.filter((c) => c.isFeed && !pendingDeletes.has(`feed:${c.id}`));

  return (
    <div className="flex flex-col divide-y">
      {accounts.length > 0 && (
        <SettingRow title="Default calendar" description="New events go here. You can pick another calendar on each event.">
          <Select
            value={defaultCal?.id ?? ""}
            onValueChange={(id) => void setDefaultCalendar(id).catch((e) => toastError(e))}
            disabled={writable.length === 0}
          >
            <SelectTrigger>
              <SelectValue placeholder="No calendar yet" />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => {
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
      {cal.error && (
        <p className="flex items-start gap-2 py-4 text-sm text-destructive">
          <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
          {cal.error}
        </p>
      )}
      <Subsection card title="Calendars" description="Tick the calendars to show on the Calendar page and choose each one's color.">
        {accounts.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-3.5 text-sm text-muted-foreground">
            Add an account to see its calendars here, or subscribe to a calendar by its address below.
          </p>
        ) : (
          <GoogleCalendars accounts={accounts} calendars={cal.calendars} onAccountsChanged={onAccountsChanged} onSignIn={onSignIn} />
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
function Subsection({ title, description, action, card, children }: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  /** It ends in a card, whose own edge does the job of the page's divider: no line after it, and the gap that follows a card on other pages. */
  card?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("flex flex-col gap-3 py-5 first:pt-0", card && "border-b-0 pb-1")}>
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

/** What you can do in a calendar that isn't yours. */
const ACCESS_TEXT: Record<string, string> = {
  writer: "You can edit",
  reader: "View only",
  freeBusyReader: "Free/busy only",
};

/** Every account's calendars in one list, each row naming its account; then accounts that still need to allow access. */
function GoogleCalendars({ accounts, calendars, onAccountsChanged, onSignIn }: {
  accounts: Account[];
  calendars: CalendarInfo[];
  onAccountsChanged: () => void;
  onSignIn: () => void;
}) {
  const allowed = accounts.filter((a) => a.calendarAccess);
  return (
    <div className="flex flex-col gap-3">
      {allowed.filter((a) => a.calendarError && !a.signedOut).map((a) => (
        <p key={a.id} className="flex items-start gap-2 text-sm text-destructive">
          <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{a.email}: {a.calendarError}</span>
        </p>
      ))}
      {allowed.length > 0 && (
        <div className="overflow-hidden rounded-lg border">
          <SignedOutBanner accounts={allowed.filter((a) => a.signedOut)} />
          <div className="flex flex-col divide-y">
            {allowed.map((a) => {
              const own = calendars.filter((c) => c.accountId === a.id);
              const signIn = a.signedOut && <SignInAgain onClick={onSignIn} />;
              return own.length > 0 ? (
                // One button for the account, on its first calendar.
                own.map((c, i) => <CalendarRow key={c.id} calendar={c} account={a} signIn={i === 0 && signIn} />)
              ) : (
                <div key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{a.email}</div>
                    <div className="text-xs text-muted-foreground">
                      {a.calendarError || a.signedOut ? "No calendars yet." : "Calendars appear here after the first sync."}
                    </div>
                  </div>
                  {signIn}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {accounts.filter((a) => !a.calendarAccess).map((a) => (
        <CalendarAccess key={a.id} account={a} onAccountsChanged={onAccountsChanged} />
      ))}
    </div>
  );
}

/** An account added before Relay had a calendar: signing in once more allows it. */
function CalendarAccess({ account: a, onAccountsChanged }: { account: Account; onAccountsChanged: () => void }) {
  const [granting, setGranting] = useState(false);

  const grant = async () => {
    setGranting(true);
    try {
      await api.grantCalendarAccess(a.id);
      onAccountsChanged();
      await syncCalendars();
    } catch (e) {
      const text = errorText(e);
      if (text !== "Sign-in cancelled.") toastError(text);
    } finally {
      setGranting(false);
    }
  };

  return (
    <div className="flex items-center gap-4 rounded-lg border border-dashed px-4 py-3.5">
      <CalendarOffIcon className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 text-sm">
        <div className="truncate font-medium">{a.email} needs calendar access</div>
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
  );
}

/** A calendar: shown or not, its color, and under its name the account it's from (for Google's) and when it last synced. */
function CalendarRow({ calendar: c, account, signIn, actions }: {
  calendar: CalendarInfo;
  account?: Account;
  /** Its account's sign-in button. Before the rest, so the color resets line up down the list. */
  signIn?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const saved = c.customColor ?? c.googleColor;
  const [color, setColor] = useState(saved);
  useEffect(() => setColor(saved), [saved]);
  const timer = useRef<number | undefined>(undefined);
  const fail = useCallback((e: unknown) => toastError(e), []);

  // The picker reports every drag step; save once it settles so the preview keeps up without a flood of writes.
  const pick = (next: string) => {
    setColor(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (next.toLowerCase() !== saved.toLowerCase()) void setCalendarColor(c.id, next).catch(fail);
    }, 200);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const access = c.accessRole === "owner" ? null : (ACCESS_TEXT[c.accessRole] ?? c.accessRole);
  const lastSync = account ? account.calendarSync : c.lastSync;
  const synced = lastSync ? `${account?.signedOut ? "Last synced" : "Synced"} ${relativeTime(lastSync)}` : "Not synced yet";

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
          {account && `${account.email} · `}
          {/* Signed out, the strip above the list says why it stopped. */}
          {account?.calendarError && !account.signedOut ? <span className="text-destructive">Couldn't sync</span> : synced}
          {access && ` · ${access}`}
          {c.lastError && <span className="text-destructive"> · {c.lastError}</span>}
        </div>
      </div>
      {/* Everything you can do to the calendar, together at the row's end. */}
      {(signIn || c.customColor || actions) && (
        <div className="flex shrink-0 items-center gap-1.5">
          {signIn}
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

/** Google: the accounts mail and calendars come from, and the one-time sign-in setup. Saves when you leave a field. */
function GoogleTab({ accounts, onChanged, onSignIn, signingIn }: {
  accounts: Account[];
  onChanged: () => void;
  onSignIn: () => void;
  signingIn: boolean;
}) {
  // One draft for the whole page: saving writes the whole config, so two copies would undo each other.
  const [cfg, setCfg] = useState<Config | null>(null);
  const draft = useRef<Config | null>(null);
  const saved = useRef<Config | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());

  const edit = (patch: Partial<Config>) => {
    if (!draft.current) return;
    draft.current = { ...draft.current, ...patch };
    setCfg(draft.current);
  };
  /** Saves what's been typed, after any save still running. */
  const save = useCallback(() => {
    const next = draft.current;
    if (!next || next === saved.current) return;
    const before = saved.current;
    saved.current = next;
    saving.current = saving.current.then(async () => {
      try {
        await api.saveConfig({ ...next, shortcuts: getOverrides() });
      } catch (e) {
        // Still unsaved, so leaving a field tries again.
        if (saved.current === next) saved.current = before;
        toastError(e);
      }
    });
  }, []);

  useEffect(() => {
    api.getConfig().then((c) => {
      draft.current = saved.current = c;
      setCfg(c);
    }).catch((e) => toastError(e));
    // Closing Settings or changing page with a field still in focus doesn't blur it.
    return save;
  }, [save]);

  const canSignIn = !!cfg?.googleClientId.trim() && !!cfg.googleClientSecret.trim();
  // Google's sign-in reads the saved ID and secret, so a save under way finishes first.
  const signIn = () => {
    save();
    void saving.current.then(onSignIn);
  };
  const title = (
    <SectionTitle
      action={
        <Tip label="Add account" align="end">
          <Button variant="outline" size="icon-sm" aria-label="Add account" disabled={signingIn || !canSignIn} onClick={signIn}>
            <IconPlus />
          </Button>
        </Tip>
      }
    >
      Google accounts
    </SectionTitle>
  );

  if (!cfg) {
    return (
      <>
        {title}
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      </>
    );
  }

  return (
    <>
      {title}
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-snug text-muted-foreground">
          {!canSignIn ? "Fill in the sign-in setup below to add an account."
            : accounts.length ? "Mail and calendars from these accounts appear in Relay."
            : "Add an account to see its mail and calendars in Relay."}
        </p>
        {accounts.length > 0 && (
          <div className="overflow-hidden rounded-lg border">
            <SignedOutBanner accounts={accounts.filter((a) => a.signedOut)} />
            <div className="flex flex-col divide-y">
              {accounts.map((a) => (
                <AccountRow key={a.id} account={a} onChanged={onChanged} onReconnect={signIn} />
              ))}
            </div>
          </div>
        )}
      </div>
      <GoogleSetup id={cfg.googleClientId} secret={cfg.googleClientSecret} startOpen={!canSignIn} onEdit={edit} onSave={save} />
    </>
  );
}

/** The Google app registration Relay signs in with: needed once, so it's folded away after that. */
function GoogleSetup({ id, secret, startOpen, onEdit, onSave }: {
  id: string;
  secret: string;
  startOpen: boolean;
  onEdit: (patch: Partial<Config>) => void;
  onSave: () => void;
}) {
  return (
    <FoldCard
      title="Sign-in setup"
      description={<>The Google app Relay signs in with. Steps are in <code>docs/SETUP.md</code>.</>}
      startOpen={startOpen}
    >
      <FieldGroup className="border-t p-4">
        <Field>
          <FieldLabel htmlFor="g-id">OAuth client ID (Desktop app)</FieldLabel>
          <Input id="g-id" value={id} onChange={(e) => onEdit({ googleClientId: e.target.value })} onBlur={onSave} placeholder="1234-abc.apps.googleusercontent.com" />
        </Field>
        <Field>
          <FieldLabel htmlFor="g-secret">OAuth client secret</FieldLabel>
          <Input id="g-secret" type="password" value={secret} onChange={(e) => onEdit({ googleClientSecret: e.target.value })} onBlur={onSave} placeholder="GOCSPX-…" />
        </Field>
      </FieldGroup>
    </FoldCard>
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

/** Browser > General: the default browser, where links open, the toolbar, YouTube, and sleeping and unloading tabs. */
function BrowserTab() {
  const defaultBrowser = useDefaultBrowser();
  const target = useLinkTarget();
  const middle = useMiddleClick();
  const times = useSleepTimes();
  const tint = useTintMode();
  const titleOnly = useTitleOnly();
  const theater = useYoutubeTheater();
  return (
    <div className="flex flex-col gap-6">
      <DefaultBrowserCard browser={defaultBrowser} />
      <div className="flex flex-col divide-y">
        {/* With Relay the default browser, both choices are Relay. */}
        {defaultBrowser?.status !== "relay" && (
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
        )}
        <SettingRow title="Middle-click opens links in" description="A background tab loads while you stay on the page you're reading.">
          <Select value={middle} onValueChange={(v) => setMiddleClick(v as MiddleClick)}>
            <SelectTrigger aria-label="Middle-click opens links in"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(MIDDLE_CLICKS) as MiddleClick[]).map((id) => <SelectItem key={id} value={id}>{MIDDLE_CLICKS[id]}</SelectItem>)}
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
        <SettingRow title="Always use theater mode on YouTube" description="Videos open in the wide view. Press T on a video to leave it until YouTube next loads.">
          <Switch checked={theater} onCheckedChange={setYoutubeTheater} aria-label="Always use theater mode on YouTube" />
        </SettingRow>
        <SettingRow title="Put tabs to sleep after" description="Relay asks inactive tabs to pause and release memory.">
          <MinutesSelect label="Put tabs to sleep after" value={times.sleep} options={SLEEP_OPTIONS} onChange={(sleep) => setSleepTimes({ sleep })} />
        </SettingRow>
        <SettingRow title="Unload tabs after" description="Unloading keeps only the address. History and unsaved work can be lost.">
          <MinutesSelect label="Unload tabs after" value={times.unload} options={UNLOAD_OPTIONS} onChange={(unload) => setSleepTimes({ unload })} />
        </SettingRow>
      </div>
    </div>
  );
}

/** Browser > Privacy: tracking prevention, site permissions and clearing data. */
function BrowserPrivacyTab() {
  const tracking = useTrackingLevel();
  const [clearing, setClearing] = useState(false);
  const clear = async (permissionsOnly: boolean) => {
    setClearing(true);
    try {
      await api.browser.clear(permissionsOnly);
      if (!permissionsOnly) { clearSiteColors(); clearBrowserSession(); forgetClosed(null); await api.history.clear(null); }
      toast.success(permissionsOnly ? "Browser permissions reset" : "Browser data cleared");
    } catch (error) { toastError(error); }
    finally { setClearing(false); }
  };
  return (
    <div className="flex flex-col divide-y">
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
function HistoryTab() {
  const [cfg, setCfg] = useState<HistoryConfig | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [range, setRange] = useState("hour");
  const [clearing, setClearing] = useState(false);
  const refresh = () => api.history.count().then(setCount, () => {});
  useEffect(() => {
    api.getConfig().then((c) => setCfg(c.history)).catch((e) => toastError(e));
    void refresh();
  }, []);
  const save = (patch: Partial<HistoryConfig>) => {
    if (!cfg) return;
    const next = { ...cfg, ...patch };
    setCfg(next);
    api.history.saveConfig(next).then((c) => { setCfg(c.history); void refresh(); }, (e) => { setCfg(cfg); toastError(e); });
  };
  const clear = async () => {
    setClearing(true);
    try {
      const since = CLEAR_RANGES[range]!.since();
      await api.history.clear(since);
      forgetClosed(since);
      void refresh();
    } catch (e) { toastError(e); }
    finally { setClearing(false); }
  };
  if (!cfg) return null;
  return (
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
      <SettingRow title="Clear history" description={count === null ? "Forget the pages you've visited." : `${count.toLocaleString()} ${count === 1 ? "page" : "pages"} remembered. Cookies and site data stay; clear those under Privacy.`}>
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

/** Chats: the Telegram account, and how wide a conversation is. */
function ChatsTab({ onConnect }: { onConnect: () => void }) {
  const width = useChatWidth();
  return (
    <div className="flex flex-col gap-6">
      <TelegramCard onConnect={onConnect} />
      <div className="flex flex-col divide-y">
        <SettingRow title="Conversation width" description="How wide messages and the message box can grow in chats. In a wider window they stay centred.">
          <WidthSelect value={width} onChange={setChatWidth} />
        </SettingRow>
      </div>
    </div>
  );
}

/** What Windows tells you about while you're elsewhere. Websites ask for themselves, and Relay's own pop-ups are in Appearance. */
function NotificationsTab() {
  const prefs = useNotificationPrefs();
  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Telegram messages" description="New messages in chats you haven't muted or archived.">
        <Switch checked={prefs.chats} onCheckedChange={(chats) => setNotifications({ chats })} aria-label="Telegram messages" />
      </SettingRow>
      <SettingRow title="Code sessions" description="When a session needs an answer, or your OK, to carry on.">
        <Switch checked={prefs.sessions} onCheckedChange={(sessions) => setNotifications({ sessions })} aria-label="Code sessions" />
      </SettingRow>
      <SettingRow title="Test notification" description="Shows one the way Windows will. Websites you allow to send notifications look the same, with the site's name underneath.">
        <Button variant="outline" onClick={() => void testNotification().catch((e) => toastError(e))}>
          Test
        </Button>
      </SettingRow>
    </div>
  );
}

/** Code > General: the Claude app's "Allow bypass permissions mode", shared with it (agent/bypass.ts), and Code sessions' own width. */
function CodeTab() {
  const allowed = useBypassAllowed();
  const width = useCodeWidth();
  useEffect(() => loadBypass(), []);
  return (
    <div className="flex flex-col divide-y">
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

const LABELS = ["Personal", "Work", "School"];

/** Google Calendar's own palette, so a colour picked here also looks at home in Google. */
const CALENDAR_COLORS = [
  "#d50000", "#e67c73", "#f4511e", "#f6bf26", "#33b679", "#0b8043",
  "#039be5", "#3f51b5", "#7986cb", "#8e24aa", "#616161", "#a79b8e",
];

/** The top strip of a list of accounts or their calendars while any account needs signing in again. The rows have the button for it. */
function SignedOutBanner({ accounts }: { accounts: Account[] }) {
  return (
    <AnimatePresence initial={false}>
      {accounts.length > 0 && (
        <motion.div
          role="status"
          className="overflow-hidden"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={smooth}
        >
          <div className="truncate border-b bg-destructive/10 px-3 py-2.5 text-sm font-medium text-destructive">
            Sign in again to keep syncing {accounts.length === 1 ? accounts[0]!.email : `${accounts.length} accounts`}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SignInAgain({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="outline" size="sm" className="shrink-0" onClick={onClick}>
      <IconLogin2 />
      Sign in again
    </Button>
  );
}

function AccountRow({ account: a, onChanged, onReconnect }: {
  account: Account;
  onChanged: () => void;
  onReconnect: () => void;
}) {
  const [color, setColor] = useState(a.color);
  const labels = LABELS.includes(a.label) ? LABELS : [...LABELS, a.label];

  const update = async (label: string, nextColor: string) => {
    try {
      await api.updateAccount(a.id, label, nextColor);
      onChanged();
    } catch (e) {
      toastError(e);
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
      toastError(e);
    }
  };

  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      {/* Signed out, the mark takes the colour's place, as in the sidebar. */}
      <IconSwap>
        {a.signedOut ? (
          <span key="signed-out" className="flex size-7 items-center justify-center">
            <IconAlertCircle className="size-4.5 text-destructive" aria-label="Signed out" />
          </span>
        ) : (
          <ColorPicker key="color" label="Account color" value={color} onChange={pickColor} presets={accountColors()} />
        )}
      </IconSwap>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{a.email}</div>
        {a.signedOut ? (
          <div className="truncate text-xs text-muted-foreground">
            {a.lastSync ? `Last synced ${relativeTime(a.lastSync)}` : "Not synced yet"}
          </div>
        ) : a.lastError ? (
          <div className="text-xs wrap-anywhere text-destructive">{a.lastError}</div>
        ) : (
          <div className="truncate text-xs text-muted-foreground">
            {a.lastSync ? `Synced ${relativeTime(a.lastSync)}` : "Not synced yet"}
          </div>
        )}
      </div>
      {/* Signing in is the only thing to do with a signed-out account; its label can wait. */}
      {a.signedOut ? (
        <SignInAgain onClick={onReconnect} />
      ) : (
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
      )}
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
  const s = u.status;
  const busy = s.kind === "checking" || s.kind === "downloading" || s.kind === "installing";
  const checked = u.checkedAt ? `Checked ${relativeTime(u.checkedAt)}` : null;
  const checking = s.kind === "checking";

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
            disabled={busy}
            onClick={() => void checkForUpdates()}
          >
            <IconSwap>{checking ? <Spinner /> : <IconRefresh />}</IconSwap>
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
      <div className="mt-6 flex flex-col divide-y">
        <SettingRow
          title="Check for updates automatically"
          description="Relay, and the Claude Code and Codex CLIs under Code, when Relay starts and every few hours. Nothing installs until you choose Update."
        >
          <Switch checked={u.auto} onCheckedChange={setAutoUpdate} aria-label="Check for updates automatically" />
        </SettingRow>
      </div>
    </div>
  );
}

/** A labelled setting: title and description on the left, the control on the right (or below). */
function SettingRow({ title, description, children, stacked, divider = true }: {
  title: string;
  description: string;
  children: React.ReactNode;
  stacked?: boolean;
  /** Off above a card, whose own edge does the divider's job; the gap is then the one between two cards. */
  divider?: boolean;
}) {
  return (
    // The control takes only the room it needs (up to 16rem) and the text gets the rest, 32px short of it.
    // Text boxes use FIELD_WIDTH; dropdowns fit their selected option.
    <div className={cn("py-5 first:pt-0", !divider && "border-b-0 pb-1", stacked ? "flex flex-col gap-4" : "grid grid-cols-[minmax(0,1fr)_fit-content(16rem)] items-center gap-8")}>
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

/** A row of the frosted background's card. Every control's box is as tall as the sliders, so the rows match. */
function FrostRow({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-8 px-4 py-3.5">
      <span className="text-sm">{title}</span>
      <div className="flex h-control-lg w-64 items-center justify-end">{children}</div>
    </div>
  );
}

/** A setting on a card of its own that unfolds to more, with the control (if any) at the header's right end. */
function FoldCard({ title, description, control, startOpen = false, children }: {
  title: string;
  description: React.ReactNode;
  control?: React.ReactNode;
  startOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    // As in a `card` Subsection, no divider follows it.
    <div className="border-b-0 pt-5 pb-1">
      <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border">
        <div className="group relative flex items-center justify-between gap-8 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            {/* The title is the button; its ::after stretches it over the whole header, under the control. */}
            <CollapsibleTrigger className="flex w-fit items-center gap-1 text-left text-sm font-semibold outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-1 focus-visible:after:ring-ring">
              {title}
              <RowChevron open={open} className="group-hover:text-foreground" />
            </CollapsibleTrigger>
            <div className="text-xs leading-snug text-muted-foreground">{description}</div>
          </div>
          {control}
        </div>
        <CollapsibleContent className={FOLD}>{children}</CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** The frosted background's switch, on a card that unfolds to the blur's and tint's own settings. */
function FrostCard() {
  const prefs = useAppearance();
  const block = useFrostBlock();
  return (
    <FoldCard
      title="Frosted background"
      description={
        block === "unsupported"
          ? "Needs Windows 11, so Relay's background stays solid on this PC."
          : prefs.frosted && block === "effects-off"
            ? "Transparency effects are off in Windows Settings, so the background is solid for now."
            : "The sidebar and window edges show a soft blur of what's behind Relay."
      }
      control={
        <Switch className="z-10 shrink-0" checked={prefs.frosted && block !== "unsupported"} disabled={block === "unsupported"} onCheckedChange={(frosted) => setAppearance({ frosted })} aria-label="Frosted background" />
      }
    >
      <FrostSettings disabled={!prefs.frosted || !!block} />
    </FoldCard>
  );
}

/** Out of reach, and faded like the disabled switch, while the background is solid. */
function FrostSettings({ disabled }: { disabled: boolean }) {
  const prefs = useAppearance();
  const change = (patch: Parameters<typeof setAppearance>[0]) => {
    showFrost();
    setAppearance(patch);
  };
  return (
    <div inert={disabled} className={cn("flex flex-col divide-y border-t transition-opacity", disabled && "opacity-50")}>
      <FrostRow title="Blur">
        <ValueSlider label="Blur" text={FROST_BLURS[prefs.frostBlur]} onHold={holdFrost} min={0} max={FROST_BLURS.length - 1} value={prefs.frostBlur} onValueChange={(frostBlur) => change({ frostBlur })} />
      </FrostRow>
      <FrostRow title="Tint strength">
        <ValueSlider label="Tint strength" text={`${prefs.frostTint}%`} onHold={holdFrost} {...FROST_TINT} value={prefs.frostTint} onValueChange={(frostTint) => change({ frostTint })} />
      </FrostRow>
      <FrostRow title="Tint color">
        <div className="flex shrink-0 items-center gap-2.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Theme gray"
                aria-pressed={!prefs.frostColor}
                onClick={() => change({ frostColor: "" })}
                className="size-6 rounded-full border border-border-strong bg-sidebar transition-[box-shadow,scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-110 focus-visible:scale-110"
                style={{ boxShadow: prefs.frostColor ? undefined : "0 0 0 2px var(--background), 0 0 0 3.5px var(--primary)" }}
              />
            </TooltipTrigger>
            <TooltipContent>Theme gray</TooltipContent>
          </Tooltip>
          <CustomSwatch color={prefs.frostColor} value={prefs.frostColor || ACCENTS[0].light} selected={prefs.frostColor !== ""} ring="var(--primary)" onChange={(frostColor) => change({ frostColor })} />
        </div>
      </FrostRow>
    </div>
  );
}

function AppearanceTab() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const prefs = useAppearance();
  const current = theme ?? "mixed";
  const font = FONTS.find((x) => x.id === prefs.font);
  const missingFont = font?.needs && !isFontInstalled(font.needs) ? font : null;

  return (
    <div className="flex flex-col divide-y">
      <SettingRow title="Theme" description="Choose how Relay looks." stacked divider={false}>
        <div className="grid grid-cols-3 gap-4">
          {THEMES.map((t) => (
            <ThemeCard key={t.id} id={t.id} label={t.label} selected={current === t.id} onSelect={() => setTheme(t.id)} />
          ))}
        </div>
      </SettingRow>
      <FrostCard />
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
          <CustomSwatch
            color={prefs.customAccent && (resolvedTheme === "dark" ? customAccent(prefs.customAccent).dark : prefs.customAccent)}
            value={prefs.customAccent || ACCENTS[0].light}
            selected={prefs.accent === CUSTOM_ACCENT}
            onChange={(hex) => setAppearance({ accent: CUSTOM_ACCENT, customAccent: hex })}
            onSelect={() => setAppearance({ accent: CUSTOM_ACCENT })}
          />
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
      <SettingRow title="Gradient buttons" description="How Compose, Add Bookmark and Done in Settings look: white text on a deeper blue, or navy text on a paler one.">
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
    </div>
  );
}

const RAINBOW = "conic-gradient(#f44 0deg, #fb3 60deg, #4d6 120deg, #3cf 180deg, #46f 240deg, #c4f 300deg, #f44 360deg)";

/** A swatch for a colour of your own (the accent's, the frosted tint's): a rainbow ring around the picked colour
 *  that opens Relay's colour picker. */
function CustomSwatch({ color, value, selected, ring = color, onChange, onSelect }: {
  /** The colour picked, as it's shown; "" until one is. */
  color: string;
  /** Where the picker starts. */
  value: string;
  selected: boolean;
  /** The selected ring's colour, where the picked one can be too dark to see. */
  ring?: string;
  onChange: (hex: string) => void;
  /** Goes back to the colour picked before, when another swatch is selected. */
  onSelect?: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex">
          <ColorPicker
            label="Custom color"
            value={value}
            onChange={onChange}
            trigger={
              <button
                type="button"
                aria-label="Custom color"
                className="relative flex size-6 items-center justify-center rounded-full transition-[box-shadow,scale] duration-200 ease-(--ease-out-soft) outline-none hover:scale-110 focus-visible:scale-110"
                style={{
                  background: RAINBOW,
                  boxShadow: selected && color ? `0 0 0 2px var(--background), 0 0 0 3.5px ${ring}` : undefined,
                }}
                onClick={() => {
                  if (color && !selected) onSelect?.();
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
            void resetAllBindings().catch((e) => toastError(e))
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
      toastError(e);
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
  () => toast.success("Test: success"),
  () => toast.info("Test: info"),
  () => toast.warning("Test: warning"),
  () => toast.error("Test: error"),
  () => {
    const id = toast.loading("Test: loading");
    setTimeout(() => toast.success("Test: loaded", { id }), 2000);
  },
];
let nextTest = 0;
function testToast() {
  TEST_TOASTS[nextTest]();
  nextTest = (nextTest + 1) % TEST_TOASTS.length;
}
