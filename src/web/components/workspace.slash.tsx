import { Sparkles, Terminal } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import type { SlashItem } from "@/lib/workspace.slash.ts";

/** DOM id of one option, for `aria-activedescendant` on the textarea. */
export const slashOptionId = (listId: string, i: number): string => `${listId}-opt-${i}`;

interface Props {
  listId: string;
  items: readonly SlashItem[];
  active: number;
  onPick: (item: SlashItem) => void;
  onHover: (i: number) => void;
}

const SAY = words(
  { list: "Commands and skills", none: "Nothing by that name", skill: "Skill", newChat: "New chat", command: "Command" },
  { list: "Perintah dan skill", none: "Tidak ada nama itu", skill: "Skill", newChat: "Chat baru", command: "Perintah" },
);

/** The `/` menu: a listbox the composer's combobox points at (focus stays in the textarea). */
export function SlashMenu({ listId, items, active, onPick, onHover }: Props) {
  const t = SAY();
  return (
    <ul id={listId} role="listbox" aria-label={t.list}className="absolute right-0 bottom-full left-0 z-20 mb-2 max-h-64 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">{t.none}</li>}
      {items.map((it, i) => {
        const Icon = it.kind === "skill" ? Sparkles : Terminal;
        return (
          <li
            key={`${it.kind}:${it.name}`}
            id={slashOptionId(listId, i)}
            role="option"
            aria-selected={i === active}
            // mousedown, not click: a click would blur the textarea first and close the menu.
            onMouseDown={(e) => { e.preventDefault(); onPick(it); }}
            onMouseMove={() => onHover(i)}
            className={cn("flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm max-sm:min-h-11", i === active && "bg-accent text-accent-foreground")}
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono">/{it.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{it.kind === "skill" ? t.skill : it.name === "clear" ? t.newChat : t.command}</span>
          </li>
        );
      })}
    </ul>
  );
}
