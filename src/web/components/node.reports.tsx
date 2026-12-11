import { useState } from "react";
import { FieldHint } from "@/components/field.hint.tsx";
import { Button } from "@/components/ui/button.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtRelative } from "@/lib/format.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";
import { ackReports, fetchNodeReports, useNodeRead } from "@/lib/nodes.client.ts";

/** Reports of one node as plain text: the remote machine wrote them, so no markdown, no HTML, no links. */
export function NodeReportsList({ name, tick, onChanged }: { name: string; tick: number; onChanged: () => void }) {
  const { data, error } = useNodeRead(() => fetchNodeReports(name), tick);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ack = async (target: { ids: string[] } | { all: true }) => {
    setBusy(true);
    setProblem(null);
    try {
      await ackReports(name, target);
      onChanged();
    } catch (e) {
      setProblem(couldnt("mark as done", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  if (error && !data) return <p role="alert" className="text-sm text-tone-danger-fg">{couldnt("load reports", error.message)}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading reports…</p>;
  if (!data.reports.length) return <p className="text-sm text-muted-foreground">No reports to handle.</p>;
  const now = Date.now();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{data.notice}</p>
      <ul className="flex flex-col gap-2">
        {data.reports.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-md border p-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 break-words font-medium"><span className="mr-2 uppercase text-xs text-muted-foreground">{r.kind}</span>{r.title}</span>
              <span className="flex shrink-0 items-center gap-1"><FieldHint text={REMOTE_HELP.markDone} label="Mark done" /><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void ack({ ids: [r.id] })}>Mark done</Button></span>
            </div>
            {r.body && <p className="whitespace-pre-wrap break-words text-muted-foreground">{r.body}</p>}
            {r.refs.length > 0 && <p className="break-all font-mono text-xs text-muted-foreground">{r.refs.join(", ")}</p>}
            <p className="text-xs text-fg-subtle">{fmtRelative(new Date(r.createdAt).toISOString(), now)}</p>
          </li>
        ))}
      </ul>
      {data.total > data.reports.length && <p className="text-xs text-muted-foreground">Showing {data.reports.length} of {data.total}.</p>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      <div className="flex items-center gap-1"><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void ack({ all: true })}>Mark all done</Button><FieldHint text={REMOTE_HELP.markDone} label="Mark all done" /></div>
    </div>
  );
}
