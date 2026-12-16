import { useEffect, useState } from "react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import type { ConnSwitchEvent } from "../../claude/connections.types.ts";
import { loadHistory } from "@/lib/claude.connection.ts";
import { movedText, switchText } from "@/lib/claude.connection.history.ts";
import { couldnt } from "@/lib/error.copy.ts";

const TONE = { switch: "info", dead: "danger", "all-exhausted": "danger", "back-to-primary": "success", "owner-pick": "neutral" } as const;

/** The failover history list (newest first); `version` changes after a write so it refetches without polling. */
export function ConnectionHistory({ version }: { version: string }) {
  const [rows, setRows] = useState<ConnSwitchEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => loadHistory().then((r) => { setRows(r); setError(null); }, (e: unknown) => setError(couldnt("load the failover history", (e as Error).message)));
  useEffect(() => { if (open) void load(); }, [open, version]);
  return (
    <section aria-label="Failover history" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">Failover history</h3>
        <Button size="xs" variant="outline" className={TAP} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"}</Button>
        {open && <Button size="xs" variant="ghost" className={TAP} onClick={() => void load()}>Refresh</Button>}
      </div>
      {open && error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {open && !error && rows === null && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {open && rows?.length === 0 && <p className="text-sm text-muted-foreground">No switches yet.</p>}
      {open && rows && rows.length > 0 && (
        <ul className="divide-y rounded-md border text-sm">
          {rows.map((ev, i) => (
            <li key={`${ev.at}-${i}`} className="flex flex-col gap-0.5 px-3 py-2">
              <span className="flex flex-wrap items-center gap-2">
                <ToneBadge tone={TONE[ev.kind]}>{new Date(ev.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</ToneBadge>
                <span>{switchText(ev)}</span>
              </span>
              <span className="text-xs text-muted-foreground">Cause: {ev.cause} · Host: {ev.host}{movedText(ev) && ` · ${movedText(ev)}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
