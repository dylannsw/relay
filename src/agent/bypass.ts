import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api";

/*
 * The Claude app's "Allow bypass permissions mode" (its Settings, Claude Code), which Relay reads
 * and writes in the Claude app's own config: one switch for both apps. While it's off, the Mode
 * menu offers Bypass permissions only as "Enable", which opens Relay's Settings > Code.
 */

let allowed = false;
const subs = new Set<() => void>();
const set = (v: boolean) => {
  allowed = v;
  subs.forEach((f) => f());
};

/** Reads it again: the switch may have changed in the Claude app since. */
export function loadBypass() {
  api.agent.bypassAllowed().then(set, () => {});
}

export async function setBypassAllowed(on: boolean) {
  try {
    set(await api.agent.setBypassAllowed(on));
  } catch (e) {
    toast.error(errorText(e));
  }
}

export function useBypassAllowed() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => allowed,
  );
}
