// The rows of a sidebar row's right-click menu (a tab's, a Library row's). row-menu.tsx shows them.

/** `name` picks the icon (menu-icons.ts). With `children`, the row opens a submenu. */
export type MenuRow = { id: number; name: string; label: string; enabled: boolean; separator?: boolean; children?: MenuRow[] };

export const SEPARATOR: MenuRow = { id: 0, name: "", label: "", enabled: true, separator: true };
