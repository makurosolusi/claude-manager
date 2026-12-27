import { useEffect } from "react";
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
  { list: "Commands and skills", none: "Nothing by that name", skill: "Skill", command: "Command" },
  { list: "Perintah dan skill", none: "Tidak ada nama itu", skill: "Skill", command: "Perintah" },
);

/** The `/` menu: a listbox the composer's combobox points at (focus stays in the textarea). */
export function SlashMenu({ listId, items, active, onPick, onHover }: Props) {
  const t = SAY();
  useEffect(() => { document.getElementById(slashOptionId(listId, active))?.scrollIntoView?.({ block: "nearest" }); }, [listId, active]);
  // The height cuts the last row about halfway, at 36 px a row and at 48 px: it shows that there is more.
  return (
    <ul id={listId} role="listbox" aria-label={t.list}className="absolute right-0 bottom-full left-0 z-20 mb-2 max-h-[17.125rem] overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">{t.none}</li>}
      {items.map((it, i) => {
        const Icon = it.kind === "skill" ? Sparkles : Terminal;
        return (
          <li
            key={`${it.kind}:${it.name}`}
            id={slashOptionId(listId, i)}
            role="option"
            aria-selected={i === active}
            // The textarea keeps the focus. The pick waits for the click: a panel opened on the press would close again on the release.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(it)}
            onMouseMove={() => onHover(i)}
            className={cn("flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm max-sm:min-h-11", i === active && "bg-accent text-accent-foreground")}
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {/* A narrow box puts the description under the name; the name is never cut. */}
            <span className="flex min-w-0 flex-1 flex-col @[32rem]/box:flex-row @[32rem]/box:items-baseline @[32rem]/box:gap-3">
              <span className="flex min-w-0 items-baseline gap-2 @[32rem]/box:max-w-3/5 @[32rem]/box:shrink-0">
                <span className="font-mono break-all">/{it.name}</span>
                {it.takes && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{it.takes}</span>}
              </span>
              {it.about && <span title={it.about} className="min-w-0 truncate text-xs text-muted-foreground @[32rem]/box:flex-1 @[32rem]/box:text-right">{it.about}</span>}
            </span>
            {!it.about && <span className="shrink-0 text-xs text-muted-foreground">{it.kind === "skill" ? t.skill : t.command}</span>}
          </li>
        );
      })}
    </ul>
  );
}
