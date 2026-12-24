import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { SitePermissions } from "@/components/browser.permission.tsx";
import { closeMenu } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { whoOf, type BrowserSession } from "@/lib/browser.view.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { label: "Browser sessions", none: "No session", sessions: "Sessions", thisChat: "this chat", sites: "Site permissions", end: "End session" },
  { label: "Sesi browser", none: "Tidak ada sesi", sessions: "Sesi", thisChat: "chat ini", sites: "Izin situs", end: "Akhiri sesi" },
);

const ITEM ="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-hidden max-sm:min-h-11";

/** The line a session has in the switcher: "coder · Check the sign-up form". */
export const sessionLabel = (s: Pick<BrowserSession, "startedBy" | "owner">): string => (s.owner.task ? `${whoOf(s)} · ${s.owner.task}` : whoOf(s));

/** The session switcher: a button with the viewed session that opens the list (this chat's first), and the site permissions and End session of the viewed one. */
export function BrowserSessionMenu({ sessions, viewed, chat, onPick, onEnd }: { sessions: readonly BrowserSession[]; viewed: BrowserSession | null; chat: string | null; onPick: (id: string) => void; onEnd: (s: BrowserSession) => void }) {
  const [sites, setSites] = useState(false);
  const t = SAY();
  return (
    <Popover
      label={t.label}
      trigger={(p) => (
        <button type="button" {...p} aria-haspopup="menu" disabled={sessions.length === 0} className="focus-ring inline-flex h-8 min-w-0 max-w-full items-center gap-1 rounded-md border px-2 text-sm hover:bg-accent disabled:opacity-60 max-sm:min-h-11">
          <span className="min-w-0 truncate">{viewed ? sessionLabel(viewed) : t.none}</span>
          <ChevronDown aria-hidden className="size-3.5 flex-none text-muted-foreground" />
        </button>
      )}
    >
      <div role="menu" aria-label={t.sessions} className="flex flex-col py-1">
        {sessions.map((s) => (
          <button key={s.id} type="button" role="menuitemradio" aria-checked={s.id === viewed?.id} onClick={(e) => closeMenu(e, () => onPick(s.id))} className={cn(ITEM, s.id === viewed?.id && "font-medium")}>
            <span className="min-w-0 flex-1 truncate">{sessionLabel(s)}</span>
            {chat && s.chat === chat && <span className="flex-none text-xs text-muted-foreground">{t.thisChat}</span>}
          </button>
        ))}
        {viewed && <div role="separator" className="my-1 h-px bg-border" />}
        {viewed && <button type="button" role="menuitem" aria-expanded={sites} onClick={() => setSites(!sites)} className={ITEM}>{t.sites}</button>}
        {viewed && sites && <SitePermissions key={`${viewed.profile} ${viewed.ask?.id ?? ""}`} profile={viewed.profile} />}
        {viewed && <button type="button" role="menuitem" onClick={(e) => closeMenu(e, () => onEnd(viewed))} className={cn(ITEM, "text-tone-danger-fg")}>{t.end}</button>}
      </div>
    </Popover>
  );
}
