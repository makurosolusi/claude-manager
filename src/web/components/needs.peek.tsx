import type { MouseEvent } from "react";
import { NeedMark } from "@/components/needs.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { sayOf } from "@/lib/host.say.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { originOf } from "@/lib/need.origin.ts";
import { chatIsOpen, jumpToNeed } from "@/lib/needs.jump.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { needRow } from "@/lib/overview.suggest.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ problem: "Problem", needs: "Needs you" }, { problem: "Masalah", needs: "Menunggu Anda" });

/** Rows a page of "Needs you" has: the Overview's card, the phone's sheet and the bell. */
export const NEEDS_PAGE = 4;

/**
 * What the bell's number counts, as the rows of its menu: the "Needs you" list by name, a page at a time, each going where it is answered.
 * The way to all of them stands under the menu. `onLeave`: a phone's drawer steps aside.
 */
export function NeedsPeek({ onLeave }: { onLeave?: () => void }) {
  const t = SAY();
  const { view } = useNeeds();
  const chats = useManagerRows() ?? [];
  const { approvals, requests } = useInbox();
  const taskHref = useTaskHref();
  const { visible, pager } = usePager(view?.items ?? [], NEEDS_PAGE);
  const rows = visible.map((item) => {
    const row = needRow(item, { chats, approvals, requests, taskHref });
    const { link, title = sayOf(item).title } = row;
    const chat = chats.find((c) => c.id === item.managerId);
    const go = (e: MouseEvent<HTMLAnchorElement>) => {
      if (link?.jump) {
        if (chatIsOpen(location.hash, item.managerId)) e.preventDefault();
        jumpToNeed(item);
      }
      closeMenu(e, () => onLeave?.());
    };
    return (
      <a key={item.key} role="menuitem" href={link?.href ?? hashHref("/managers/needs-you")} onClick={go} className={cn(MENU_ITEM, "gap-2.5 py-1")}>
        <NeedMark row={row} label={item.tone === "danger" ? t.problem : t.needs} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{title}</span>
          {chat && <span className="truncate text-xs text-muted-foreground">{originOf(chat)}</span>}
        </span>
      </a>
    );
  });
  return <>{rows}<Pager {...pager} label={t.needs} menu className="px-3 py-1" /></>;
}
