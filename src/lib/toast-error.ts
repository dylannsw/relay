// Every error toast: a short header saying what went wrong, and under it the reason or what to do. Errors arrive
// as one string ("Message not confirmed. Check the chat before resending.", "Couldn't run git: …"), so the header
// is its first sentence, or what comes before its first colon, and the rest is the description.

import { toast, type ExternalToast } from "sonner";
import { errorText } from "@/api";

export function splitMessage(text: string): { title: string; description?: string } {
  const [, title, rest] = /^(.+?)(?::\s+|[.!?]\s+(?=[^\p{Ll}\s]))(\S.*)$/su.exec(text.trim()) ?? [];
  // A header has no full stop.
  return title ? { title, description: rest } : { title: text.trim().replace(/\.$/, "") };
}

/** Shows an error, or a message written as "What happened. Why, or what to do." */
export function toastError(error: unknown, options?: ExternalToast) {
  const { title, description } = splitMessage(errorText(error));
  return toast.error(title, { ...options, description: description ?? options?.description });
}
