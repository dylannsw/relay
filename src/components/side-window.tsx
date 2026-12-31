import { Fragment, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { MailWindow } from "@/components/mail-window";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GradientButton } from "@/components/ui/gradient-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Tabs, TabsList } from "@/components/ui/tabs";

type Icon = ComponentType<{ className?: string }>;

export interface SidePage {
  id: string;
  label: string;
  icon: Icon;
  /** The heading it goes under; pages of a group follow each other. */
  group?: string;
  /** What a screen reader calls it, where the label alone doesn't say. */
  name?: string;
  /** Shown at the row's right edge, unless it's 0. */
  count?: number;
}

/** Brings the selected page into view in the list: a link or a notification can open one that's scrolled away. */
const showInList = (tab: HTMLElement | null) => { tab?.scrollIntoView({ block: "nearest" }); };

/** A small heading over a group of rows, dimmer than they are. */
function GroupHeading({ first, children }: { first?: boolean; children: ReactNode }) {
  return (
    <span className={cn("px-3 pb-1 text-xs font-medium text-muted-foreground/70 dark:text-muted-foreground/60", first ? "pt-1" : "pt-4")}>
      {children}
    </span>
  );
}

/**
 * The window Settings and the Library share: a title bar, a sidebar of pages beside the open one, and a footer
 * that ends in Done. `children` are the pages' TabsContent.
 */
export function SideWindow({ icon, title, description, pages, page, onPage, footer, onClose, children, ...props }:
  Omit<ComponentProps<typeof MailWindow>, "title" | "footer" | "className" | "frameClassName"> & {
    title: string;
    /** For screen readers. */
    description: string;
    pages: readonly SidePage[];
    page: string;
    onPage: (id: string) => void;
    /** The footer's left side. */
    footer?: ReactNode;
  }) {
  const groups = [...new Set(pages.map((x) => x.group))];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <MailWindow
        // Toasts keep clear of its footer (styles.css).
        data-side-window=""
        className="h-[min(90svh,54rem)] sm:max-w-5xl"
        // The menus' edge in place of the frame's ring: their rim and the dark outline just outside it
        // (the groove's colour is the same black).
        frameClassName="border border-(--menu-rim) shadow-[0_0_0_1px_var(--menu-groove)]!"
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-sonner-toaster]")) event.preventDefault();
        }}
        onClose={onClose}
        icon={icon}
        title={<DialogTitle data-label className="truncate text-base font-semibold">{title}</DialogTitle>}
        footer={<>{footer}<GradientButton className="ml-auto" onClick={onClose}>Done</GradientButton></>}
        {...props}
      >
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Tabs value={page} onValueChange={onPage} orientation="vertical" className="min-h-0 flex-1 gap-0">
          {/* No scroll bar, as in the app sidebar: the rows fade out at an edge with more past it. The
              outer half of the top and bottom padding stays put rather than scrolling, so they're gone just
              before the frame's border. */}
          <ScrollArea hideScrollbar className="h-full w-48 shrink-0 py-1" viewportClassName="fade-scroll px-2 py-1 [--fade-size:--spacing(4)]">
            <div className="hover-pill-host relative isolate flex min-h-full flex-col gap-0.5">
              {/* The app sidebar's own rows and hover fill, so the two always look and behave alike. */}
              <SidebarHoverPill active='[aria-selected="true"]' />
              <TabsList className="w-full items-stretch justify-start gap-0.5 rounded-none bg-transparent p-0">
                {groups.map((group, i) => (
                  <Fragment key={group ?? ""}>
                    {group && <GroupHeading first={!i}>{group}</GroupHeading>}
                    <SidebarMenu role="presentation">
                      {pages.filter((x) => x.group === group).map((x) => (
                        <SidebarMenuItem key={x.id} role="presentation">
                          <TabsPrimitive.Trigger asChild ref={x.id === page ? showInList : undefined} value={x.id} aria-label={x.name}>
                            <SidebarMenuButton isActive={x.id === page} className="scroll-my-8 px-3">
                              <x.icon />
                              {x.label}
                            </SidebarMenuButton>
                          </TabsPrimitive.Trigger>
                          {!!x.count && <SidebarMenuBadge>{x.count}</SidebarMenuBadge>}
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </Fragment>
                ))}
              </TabsList>
            </div>
          </ScrollArea>
          <div aria-hidden className="menu-divider-upright menu-divider-strong shrink-0 self-stretch" />
          {children}
        </Tabs>
      </MailWindow>
    </Dialog>
  );
}
