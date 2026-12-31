import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { commandAt, SORT_COMMANDS, type SortCommand } from "@/library/filter";
import { SearchField } from "@/components/search-field";
import { MenuHoverPill } from "@/components/ui/menu-hover-pill";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

/**
 * History's search field, whose @ commands set the order (filter.ts). Typing @ lists them: the arrow keys move
 * through the list, Enter or Tab picks, and Escape closes it, before Escape's usual clearing of the field. The
 * rest of the highlighted command is filled in after what's typed, selected, as the command bar does with addresses;
 * the right arrow takes it too.
 */
export function HistorySearch({ value, onValueChange, autoFocus }: { value: string; onValueChange: (value: string) => void; autoFocus: boolean }) {
  const field = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** The text the list was closed on; it's back once that changes. */
  const [closedOn, setClosedOn] = useState<string>();
  /** The text last grew, so its command is finished for it; deleting leaves what's left alone. */
  const [filling, setFilling] = useState(false);
  const inserting = useRef(false);
  const typing = commandAt(value, caret);
  const choices = typing && closedOn !== value ? SORT_COMMANDS.filter((x) => x.name.startsWith(typing.name)) : [];
  const open = choices.length > 0;
  const at = Math.min(active, choices.length - 1);
  // Only in the field: `value` stays what was typed, so the list isn't ordered by a guess.
  const completion = open && filling && caret === value.length ? choices[at]!.name.slice(typing!.name.length) : "";

  const input = () => field.current!.querySelector("input")!;
  const shown = value + completion;
  useLayoutEffect(() => {
    if (!completion) return;
    const el = input();
    // Typing through the filled-in part leaves `shown` as it was, so React may not have put it back yet.
    if (el.value !== shown) el.value = shown;
    el.setSelectionRange(value.length, shown.length);
    // Selecting doesn't scroll: in a full field, what's being typed would be out of sight.
    el.scrollLeft = el.scrollWidth;
  }, [value, shown, completion]);

  const change = (text: string) => {
    onValueChange(text);
    setFilling(inserting.current);
    inserting.current = false;
    setCaret(input().selectionStart ?? text.length);
    setActive(0);
    setClosedOn(undefined);
  };
  const pick = (command: SortCommand) => {
    const before = value.slice(0, typing!.start) + "@" + command.name + " ";
    onValueChange(before + value.slice(caret).trimStart());
    setCaret(before.length);
    setActive(0);
    setFilling(false);
    // Once the new text is in the field, whose caret would go to its end.
    requestAnimationFrame(() => field.current && input().setSelectionRange(before.length, before.length));
  };

  return (
    <Popover open={open} onOpenChange={(o) => !o && setClosedOn(value)}>
      <PopoverAnchor asChild>
        <div
          ref={field}
          className="min-w-0 flex-1"
          onInputCapture={(e) => {
            const event = e.nativeEvent as InputEvent;
            inserting.current = !event.isComposing && event.inputType.startsWith("insert");
          }}
          onSelect={(e) => {
            const el = e.target as HTMLInputElement;
            setCaret(el.selectionStart ?? 0);
            // Moving the caret or the selection keeps what was filled in.
            if (completion && el.value === shown && (el.selectionStart !== value.length || el.selectionEnd !== shown.length)) {
              onValueChange(shown);
              setFilling(false);
            }
          }}
          onKeyDownCapture={(e) => {
            if (!open || e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              setActive((at + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
              setFilling(true);
            }
            else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey) || (e.key === "ArrowRight" && completion && !e.shiftKey)) pick(choices[at]!);
            else if (e.key === "Escape") setClosedOn(value);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <SearchField
            size="lg" autoFocus={autoFocus} value={shown} onValueChange={change} placeholder="Search, or @ to sort…" aria-label="Search History"
            autoComplete="off" spellCheck={false} role="combobox" aria-autocomplete="both" aria-expanded={open}
            aria-controls={open ? "history-commands" : undefined} aria-activedescendant={open ? `history-command-${choices[at]!.name}` : undefined}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        // The field's width, given outright: the trigger-width variable comes a moment late, after the highlight is measured.
        className="w-72 p-2"
        // Typing carries on in the field while the list shows.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        // The field's own key handler closes it.
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => { if (field.current?.contains(e.target as Node)) e.preventDefault(); }}
      >
        <ul role="listbox" id="history-commands" aria-label="Sort by" className="relative isolate flex flex-col gap-1">
          <MenuHoverPill list="listbox" />
          {choices.map((x, i) => (
            <li key={x.name} id={`history-command-${x.name}`} role="option" aria-selected={i === at}>
              <button
                type="button"
                tabIndex={-1}
                // Picks without taking focus from the field.
                onMouseDown={(e) => { e.preventDefault(); pick(x); }}
                onMouseMove={() => i !== at && setActive(i)}
                className={cn("flex w-full items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none", i === at && "text-accent-foreground")}
              >
                @{x.name}
                <span className="truncate text-xs text-muted-foreground">{x.does}</span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
