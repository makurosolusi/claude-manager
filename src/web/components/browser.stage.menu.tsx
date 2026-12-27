import { useState } from "react";
import { Check, Crosshair, Ellipsis, Power, ShieldCheck, Video } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { SitePermissions } from "@/components/browser.permission.tsx";
import { RECORD_DEFAULT, recordLabel } from "@/components/browser.record.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import type { BrowserSession } from "@/lib/browser.view.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { more: "More actions", point: "Point", sites: "Site permissions", end: "End session" },
  { more: "Aksi lainnya", point: "Tunjuk", sites: "Izin situs", end: "Akhiri sesi" },
);

const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent disabled:opacity-50";

export interface BrowserStageMenuProps {
  session: Pick<BrowserSession, "profile" | "ask">;
  pointing: boolean;
  /** Each action is in the menu only when its handler is given. */
  onPoint?: () => void;
  onRecord?: (seconds: number) => void;
  recording: boolean;
  onEnd?: () => void;
  busy?: boolean;
}

/** The live view's "…" menu on a phone: the actions that have no room in the header. */
export function BrowserStageMenu({ session, pointing, onPoint, onRecord, recording, onEnd, busy }: BrowserStageMenuProps) {
  const [sites, setSites] = useState(false);
  const t = SAY();
  return (
    <span className="flex-none sm:hidden">
      <Popover label={t.more} align="end" trigger={(p) => <Button size="sm" variant={pointing ? "default" : "outline"} aria-label={t.more} title={t.more} className="min-h-11 min-w-11" {...p} aria-haspopup="menu"><Ellipsis aria-hidden /></Button>}>
        <div role="menu" aria-label={t.more} className="flex w-72 max-w-full flex-col py-1">
          {onPoint && <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, onPoint)}><Crosshair aria-hidden className="size-4" />{t.point}{pointing && <Check aria-hidden className="ml-auto size-4" />}</button>}
          {onRecord && <button type="button" role="menuitem" className={ITEM} disabled={recording} onClick={(e) => closeMenu(e, () => onRecord(RECORD_DEFAULT))}><Video aria-hidden className="size-4" />{recordLabel(RECORD_DEFAULT)}</button>}
          <button type="button" role="menuitem" aria-expanded={sites} className={ITEM} onClick={() => setSites(!sites)}><ShieldCheck aria-hidden className="size-4" />{t.sites}</button>
          {sites && <SitePermissions key={`${session.profile} ${session.ask?.id ?? ""}`} profile={session.profile} />}
          {onEnd && <div role="separator" className="my-1 h-px bg-border" />}
          {onEnd && <button type="button" role="menuitem" className={cn(ITEM, "text-tone-danger-fg")} disabled={busy} onClick={(e) => closeMenu(e, onEnd)}><Power aria-hidden className="size-4" />{t.end}</button>}
        </div>
      </Popover>
    </span>
  );
}
