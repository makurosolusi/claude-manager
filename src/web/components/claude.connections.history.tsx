import { useEffect, useState } from "react";
import { ArrowLeftRight, Ban, Check, History, TriangleAlert, UserRound } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import type { ConnSwitchEvent } from "../../claude/connections.types.ts";
import { loadHistory } from "@/lib/claude.connection.ts";
import { movedText, switchText } from "@/lib/claude.connection.history.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { CONN_SAY } from "@/lib/claude.connection.words.ts";
import { fmtTime } from "@/lib/format.ts";

const TONE = { switch: "info", dead: "danger", "all-exhausted": "danger", "back-to-primary": "success", "owner-pick": "neutral" } as const;
const ICON = { switch: ArrowLeftRight, dead: Ban, "all-exhausted": TriangleAlert, "back-to-primary": Check, "owner-pick": UserRound } as const;

/** The failover history list (newest first); `version` changes after a write so it refetches without polling. */
export function ConnectionHistory({ version }: { version: string }) {
  const [rows, setRows] = useState<ConnSwitchEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => loadHistory().then((r) => { setRows(r); setError(null); }, (e: unknown) => setError(COULDNT()(CONN_SAY().loadHistory, (e as Error).message)));
  useEffect(() => { if (open) void load(); }, [open, version]);
  const t = CONN_SAY();
  return (
    <section aria-label={t.history} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium"><History aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.history}</h3>
        <Button size="xs" variant="outline" className={TAP} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? t.hide : t.show}</Button>
        {open && <Button size="xs" variant="ghost" className={TAP} onClick={() => void load()}>{t.refresh}</Button>}
      </div>
      {open && error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {open && !error && rows === null && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {open && rows?.length === 0 && <p className="text-sm text-muted-foreground">{t.noSwitches}</p>}
      {open && rows && rows.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-foreground/[0.04] text-sm">
          {rows.map((ev, i) => (
            <li key={`${ev.at}-${i}`} className="flex flex-col gap-0.5 px-3 py-2 hover:bg-foreground/[0.04]">
              <span className="flex flex-wrap items-center gap-2">
                <ToneBadge tone={TONE[ev.kind]} icon={ICON[ev.kind]}>{fmtTime(ev.at)}</ToneBadge>
                <span>{switchText(ev)}</span>
              </span>
              <span className="text-xs text-muted-foreground">{t.cause(ev.cause, ev.host)}{movedText(ev) && ` · ${movedText(ev)}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
