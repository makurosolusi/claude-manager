import { useCallback, useEffect, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { fmtDate } from "../lib/format.ts";
import type { AuditEntry } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";

/** One audit line as text: time, who, what and the detail. */
export const auditLine = (e: AuditEntry): string => `${fmtDate(e.at)}  ${e.actor}  ${e.action}  ${JSON.stringify(e.detail)}`;

/** The audit log of one item, newest first, with "load more". */
export function ItemAudit({ id }: { id: number }) {
  const api = useApi();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (before?: number) => {
    try {
      const r = await api.call<{ entries: AuditEntry[]; nextBefore: number | null }>("GET", `/v1/admin/audit?itemId=${id}&limit=50${before ? `&before=${before}` : ""}`);
      setEntries((all) => (before ? [...all, ...r.entries] : r.entries));
      setNext(r.nextBefore);
    } catch (e) {
      setError(errorText(e));
    }
  }, [api, id]);
  useEffect(() => { void load(); }, [load]);
  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  return (
    <div className="flex flex-col gap-2">
      {entries.length === 0 && <p className="text-muted-foreground">Nothing recorded for this item.</p>}
      <ul className="flex flex-col gap-1 font-mono text-xs">{entries.map((e) => <li key={e.id}>{auditLine(e)}</li>)}</ul>
      {next !== null && <div><Button size="sm" variant="outline" onClick={() => void load(next)}>Load more</Button></div>}
    </div>
  );
}
