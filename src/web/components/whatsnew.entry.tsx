import { Gift } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useWhatsnew, WHATSNEW_PATH } from "@/lib/whatsnew.client.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring-inset";
const SAY = words({ news: "What's new", unread: (n: number) => `${n} unread` }, { news: "What's new", unread: (n) => `${n} belum dibaca` });

/** The unread dot; it goes once the page was opened. */
export const UnreadDot = ({ className }: { className?: string }) => <span aria-hidden data-unread-dot className={cn("size-2 shrink-0 rounded-full bg-tone-info", className)} />;

/** The link itself, without data hooks (tests render it). `rail` shows the icon only, `tall` gives 44px rows, `bar` fits the status bar. */
export function WhatsnewLink({ unread, rail, tall, bar }: { unread: number; rail?: boolean; tall?: boolean; bar?: boolean }) {
  const t = SAY();
  const label = unread ? `${t.news}, ${t.unread(unread)}` : t.news;
  if (bar) return (
    <Tooltip side="top" className="h-full min-w-0" content={label}>
      <a href={hashHref(WHATSNEW_PATH)} aria-label={label} className="status-item">
        <Gift aria-hidden className="size-3.5 flex-none" />
        <span className="truncate">{t.news}</span>
        {unread > 0 && <UnreadDot />}
      </a>
    </Tooltip>
  );
  const link = (
    <a
      href={hashHref(WHATSNEW_PATH)} aria-label={rail ? label : undefined}
      className={cn(
        "relative flex w-full items-center gap-2.5 text-[13px]", tall ? "min-h-11" : rail ? "h-9" : "h-8 rounded-md", rail ? "justify-center" : "px-3", FOCUS,
        "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
      )}
    >
      <Gift aria-hidden className="size-4 shrink-0" />
      <span className={rail ? "sr-only" : "truncate"}>{t.news}</span>
      {unread > 0 && !rail && <span className="sr-only">, {t.unread(unread)}</span>}
      {unread > 0 && <UnreadDot className={rail ? "absolute top-1.5 right-2" : "ml-auto"} />}
    </a>
  );
  return rail ? <Tooltip side="right" className="w-full" content={label}>{link}</Tooltip> : link;
}

/** "What's new" in the drawer footer and the status bar, with an unread dot after an update. */
export function WhatsnewEntry({ rail, tall, bar }: { rail?: boolean; tall?: boolean; bar?: boolean }) {
  const { view } = useWhatsnew();
  return <WhatsnewLink unread={view?.unread ?? 0} rail={rail} tall={tall} bar={bar} />;
}
