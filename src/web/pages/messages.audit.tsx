import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Button } from "@/components/ui/button.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { actionText, AUDIT_PAGE, fetchAudit, type AuditEntry } from "@/lib/messages.client.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (at: number) => new Date(at).toLocaleString();
const ACTOR: Record<string, string> = { owner: "You", rule: "A rule", system: "The system" };

/** The audit rows: who let which message through or turned it away (ids and reason codes only, never message text). */
export function AuditRows({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <EmptyState icon={UI_ICON.empty} title="The audit is empty" line="Every review decision and settings change is listed here." />;
  return (
    <ul className="flex flex-col divide-y rounded-lg border text-sm">
      {entries.map((e) => (
        <li key={e.seq} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2">
          <span className="text-muted-foreground tabular-nums">{when(e.at)}</span>
          <span>{ACTOR[e.actor] ?? e.actor}</span>
          <span className="font-medium">{actionText(e.action)}</span>
          {e.device && <span className="text-muted-foreground break-all">#{e.device.slice(0, 4)}{e.msg ? `/${e.msg}` : ""}</span>}
          {e.detail && <span className="text-muted-foreground break-all">({e.detail})</span>}
        </li>
      ))}
    </ul>
  );
}

/** The Audit tab: newest first, with "Show older" while a full page came back. */
export function AuditTab({ dataVersion }: { dataVersion: number }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (before?: number) => {
    try {
      const page = (await fetchAudit(before)).entries;
      setEntries((cur) => (before === undefined ? page : [...(cur ?? []), ...page]));
      setMore(page.length >= AUDIT_PAGE);
      setError(null);
    } catch (e) {
      setError(couldnt("load the audit", msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);

  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      {error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
    </div>
  );
  if (!entries) return <p role="status" className="text-sm text-muted-foreground">Loading the audit…</p>;
  return (
    <div className="flex flex-col gap-3">
      <AuditRows entries={entries} />
      {more && <Button size="sm" variant="outline" className="self-start" onClick={() => void load(entries.at(-1)?.seq)}>Show older</Button>}
    </div>
  );
}
