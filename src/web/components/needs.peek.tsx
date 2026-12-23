import type { MouseEvent } from "react";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { sayOf } from "@/lib/host.say.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { chatIsOpen, jumpToNeed } from "@/lib/needs.jump.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { needRow } from "@/lib/overview.suggest.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { chatTitle } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ problem: "Problem", needs: "Needs you" }, { problem: "Masalah", needs: "Menunggu Anda" });

/**
 * What the bell's number counts, as the rows of its menu: the first of the "Needs you" list by name, each going where it is answered.
 * The way to all of them stands under the menu. `onLeave`: a phone's drawer steps aside.
 */
export function NeedsPeek({ onLeave }: { onLeave?: () => void }) {
  const t = SAY();
  const { view } = useNeeds();
  const chats = useManagerRows() ?? [];
  const { approvals, requests } = useInbox();
  const taskHref = useTaskHref();
  return (view?.items ?? []).slice(0, SHOW_MORE_WIDGET).map((item) => {
    const { link, title = sayOf(item).title } = needRow(item, { chats, approvals, requests, taskHref });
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
        <LiveDot tone={item.tone} label={item.tone === "danger" ? t.problem : t.needs} pulse={false} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{title}</span>
          {chat && <span className="truncate text-xs text-muted-foreground">{chatTitle(chat)}</span>}
        </span>
      </a>
    );
  });
}
