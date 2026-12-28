import { ChevronDown } from "lucide-react";
import { Who } from "@/components/needs.ask.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import type { NeedTopic } from "@/lib/companion.focus.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { otherChats } from "@/lib/needs.ask.ts";
import { askAbout } from "@/lib/needs.point.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ other: "Another chat" }, { other: "Chat lain" });

/** Takes the item he asks about to another chat's message box. Not there without another chat. */
export function AnotherChat({ need, chat }: { need: NeedTopic; chat: string }) {
  const rows = useManagerRows() ?? [];
  const readOnly = useWriteMode() === false;
  const here = rows.find((r) => r.id === chat);
  const others = here && !readOnly ? otherChats(rows, here) : [];
  if (!others.length) return null;
  const name = SAY().other;
  return (
    <Popover label={name} align="end" trigger={(p) => <Button {...p} type="button" size="xs" variant="ghost" aria-haspopup="menu" className="flex-none text-muted-foreground">{name}<ChevronDown aria-hidden /></Button>}>
      <div role="menu" aria-label={name} className="flex w-72 max-w-full flex-col py-1">
        {others.map((c) => <button key={c.id} type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => askAbout(need, c))}><Who chat={c} /></button>)}
      </div>
    </Popover>
  );
}
