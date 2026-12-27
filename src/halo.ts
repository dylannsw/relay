// The glow that sweeps up Home when a task is added (src/components/home/shockwave.tsx): its
// palettes, and which one is used, chosen in Settings > Tasks. Stored per device.

import { useSyncExternalStore } from "react";

export type Rgb = readonly [number, number, number];

export interface HaloPalette {
  id: string;
  label: string;
  /** Four rings, inside to outside. */
  rings: readonly [Rgb, Rgb, Rgb, Rgb];
}

export const HALO_PALETTES: HaloPalette[] = [
  {
    id: "aurora",
    label: "Aurora",
    rings: [[80, 140, 255], [160, 110, 255], [255, 110, 180], [255, 190, 140]],
  },
  {
    id: "halo",
    label: "Halo",
    rings: [[255, 150, 60], [255, 190, 70], [255, 225, 120], [255, 245, 210]],
  },
  {
    id: "frost",
    label: "Frost",
    rings: [[80, 220, 175], [70, 195, 225], [180, 240, 150], [235, 255, 245]],
  },
  {
    id: "spark",
    label: "Spark",
    rings: [[140, 100, 255], [200, 130, 255], [255, 200, 110], [255, 235, 170]],
  },
];

/** The choice that turns the glow off. */
export const HALO_OFF = "off";

const KEY = "relay.halo";
const DEFAULT = "aurora";

function read(): string {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === HALO_OFF || HALO_PALETTES.some((p) => p.id === saved) ? saved! : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

let choice = read();
const listeners = new Set<() => void>();

/** The palette in use, or null when the glow is off. */
export function currentHaloPalette(): HaloPalette | null {
  return HALO_PALETTES.find((p) => p.id === choice) ?? null;
}

export function setHaloPalette(id: string) {
  choice = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage unavailable: the choice still applies for this session.
  }
  listeners.forEach((l) => l());
}

/** The chosen palette id, or `HALO_OFF`. */
export function useHaloPalette(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => choice,
  );
}
