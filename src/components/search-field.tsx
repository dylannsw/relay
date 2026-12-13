import { IconSearch } from "@tabler/icons-react";
import { cn } from "@/lib/utils";

/**
 * A search box at the top of a list: a grey field with a magnifier, no border until it has focus.
 * Escape clears it (and is only passed on once it's empty, so it doesn't also close what's around it).
 * `size="lg"` is the buttons' 38px height, for a field that heads a dialog (Import Chat).
 */
export function SearchField({
  value,
  onValueChange,
  size = "default",
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "value" | "onChange" | "size"> & {
  value: string;
  onValueChange: (value: string) => void;
  size?: "default" | "lg";
}) {
  return (
    <label
      data-slot="search-field"
      data-size={size}
      className={cn(
        "flex w-full items-center rounded-lg border border-transparent bg-muted text-sm text-muted-foreground transition-[border-color] focus-within:border-field-focus",
        // lg: 10px in counting the 1px border, so its icon lines up with the icons of px-2.5 rows below it.
        size === "lg" ? "h-9.5 gap-2.5 px-[9px]" : "h-8 gap-2 px-2.5",
        className,
      )}
    >
      <IconSearch className="size-4 shrink-0" />
      <input
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onValueChange("");
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        {...props}
      />
    </label>
  );
}
