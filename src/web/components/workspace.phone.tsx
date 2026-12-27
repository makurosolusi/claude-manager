import { useEffect, useRef } from "react";
import { ArrowLeft, SquarePen } from "lucide-react";
import { useNeedsCard } from "@/components/needs.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { ICON_BTN } from "@/components/workspace.header.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { BADGE_CAP } from "@/lib/workspace.floats.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { needs: "Needs you", backTo: (title: string) => `Back to ${title}`, back: "Back to the chat", needsCount: (count: number) => `Needs you: ${count || "nothing"}`, fresh: "New chat" },
  { needs: "Menunggu Anda", backTo: (title) => `Kembali ke ${title}`, back: "Kembali ke chat", needsCount: (count) => `Menunggu Anda: ${count ? fmtInt(count) : "tidak ada"}`, fresh: "Chat baru" },
);

/** What waits, over the whole chat area of a phone: the Overview's card with its buttons, and one tap back to the chat behind it. */
export function PhoneFirst({ chat, title, onClose }: { chat?: string; /** Name of the open chat. */ title?: string; onClose: () => void }) {
  const card = useNeedsCard({ chat, onLeave: onClose });
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <section aria-labelledby="phone-first" className="absolute inset-0 flex flex-col bg-background">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3">
        <h2 id="phone-first" ref={head} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-hidden"><NEEDS_ICON aria-hidden className="size-4 shrink-0 text-muted-foreground" />{SAY().needs} {card.head}</h2>
        {card.body}
      </div>
      <div className="flex-none border-t p-2">
        <Button type="button" variant="outline" className="h-11 w-full min-w-0" onClick={onClose}><ArrowLeft aria-hidden /><span className="min-w-0 truncate">{title ? SAY().backTo(title) : SAY().back}</span></Button>
      </div>
    </section>
  );
}

export interface PhoneNeeds { shown: boolean; toggle: () => void }

/** The phone header's own buttons, beside More: Needs you with its number (nothing at zero) and New chat. */
export function PhoneButtons({ needs, newChatHref, onNew }: { needs?: PhoneNeeds; newChatHref: string; onNew: () => void }) {
  const { count } = useNeeds();
  return (
    <>
      {needs && (count > 0 || needs.shown) && (
        <button type="button" data-phone-needs="" aria-pressed={needs.shown} aria-label={SAY().needsCount(count)} onClick={needs.toggle} className={`${ICON_BTN} relative`}>
          <NEEDS_ICON aria-hidden className="size-4" />
          {count > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-warning px-1 text-[11px] font-semibold text-background tabular-nums">{count > BADGE_CAP ? `${BADGE_CAP}+` : count}</span>}
        </button>
      )}
      {/* Below 360 px the title needs the room; the drawer has New chat too. */}
      <a data-phone-new="" href={newChatHref} aria-label={SAY().fresh} onClick={() => { onNew(); focusComposer(); }} className={`${ICON_BTN} max-[359px]:hidden`}><SquarePen aria-hidden className="size-4" /></a>
    </>
  );
}
