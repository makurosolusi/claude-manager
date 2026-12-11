import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtRelative } from "@/lib/format.ts";
import { ackReports, nodePathOf, type NodeReports } from "@/lib/nodes.client.ts";

/** Reports of one node as plain text: the remote machine wrote them, so no markdown, no HTML, no links. */
export function NodeReportsList({ name, tick, onChanged }: { name: string; tick: number; onChanged: () => void }) {
  const { data, error } = useApi<NodeReports>(nodePathOf(name, "/reports"), {}, tick);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ack = async (target: { ids: string[] } | { all: true }) => {
    setBusy(true);
    setProblem(null);
    try {
      await ackReports(name, target);
      onChanged();
    } catch (e) {
      setProblem(couldnt("acknowledge", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  if (error && !data) return <p role="alert" className="text-sm text-tone-danger-fg">{couldnt("load reports", error.message)}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading reports…</p>;
  if (!data.reports.length) return <p className="text-sm text-muted-foreground">No unacknowledged reports.</p>;
  const now = Date.now();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{data.notice}</p>
      <ul className="flex flex-col gap-2">
        {data.reports.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-md border p-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 break-words font-medium"><span className="mr-2 uppercase text-xs text-muted-foreground">{r.kind}</span>{r.title}</span>
              <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void ack({ ids: [r.id] })}>Ack</Button>
            </div>
            {r.body && <p className="whitespace-pre-wrap break-words text-muted-foreground">{r.body}</p>}
            {r.refs.length > 0 && <p className="break-all font-mono text-xs text-muted-foreground">{r.refs.join(", ")}</p>}
            <p className="text-xs text-fg-subtle">{fmtRelative(new Date(r.createdAt).toISOString(), now)}</p>
          </li>
        ))}
      </ul>
      {data.total > data.reports.length && <p className="text-xs text-muted-foreground">Showing {data.reports.length} of {data.total}.</p>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      <div><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void ack({ all: true })}>Ack all</Button></div>
    </div>
  );
}
