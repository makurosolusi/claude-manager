import { Gift } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useWhatsnew, WHATSNEW_PATH } from "@/lib/whatsnew.client.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The unread dot; it clears only with Mark all as seen. */
export const UnreadDot = ({ className }: { className?: string }) => <span aria-hidden data-unread-dot className={cn("size-2 shrink-0 rounded-full bg-tone-info", className)} />;

/** The link itself, without data hooks (tests render it). `rail` shows the icon only, `tall` gives 44px rows. */
export function WhatsnewLink({ unread, rail, tall }: { unread: number; rail?: boolean; tall?: boolean }) {
  const label = unread ? `What's new, ${unread} unread` : "What's new";
  const link = (
    <a
      href={hashHref(WHATSNEW_PATH)} aria-label={rail ? label : undefined}
      className={cn(
        "relative flex w-full items-center gap-2.5 text-[13px]", tall ? "min-h-11" : rail ? "h-9" : "h-8 rounded-md", rail ? "justify-center" : "px-3", FOCUS,
        "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
      )}
    >
      <Gift aria-hidden className="size-4 shrink-0" />
      <span className={rail ? "sr-only" : "truncate"}>What's new</span>
      {unread > 0 && !rail && <span className="sr-only">, {unread} unread</span>}
      {unread > 0 && <UnreadDot className={rail ? "absolute top-1.5 right-2" : "ml-auto"} />}
    </a>
  );
  return rail ? <Tooltip side="right" className="w-full" content={label}>{link}</Tooltip> : link;
}

/** The "What's new" row in the sidebar and drawer footers, with an unread dot after an update. */
export function WhatsnewEntry({ rail, tall }: { rail?: boolean; tall?: boolean }) {
  const { view } = useWhatsnew();
  return <WhatsnewLink unread={view?.unread ?? 0} rail={rail} tall={tall} />;
}
