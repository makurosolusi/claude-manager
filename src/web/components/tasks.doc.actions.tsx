import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { closeTask, promoteTask } from "@/lib/tasks.client.ts";
import { docActions, docFile } from "@/lib/tasks.docs.ts";
import type { Task } from "../../tasks/tasks.types.ts";

const REASON_MAX = 2000;

interface Props {
  t: Pick<Task, "id" | "kind" | "status" | "doc">;
  /** Runs a write with the drawer's busy and error handling. */
  act: (run: () => Promise<unknown>, then?: () => void) => Promise<void>;
  busy: boolean;
}

/** The owner's buttons on a research or plan card: promote a research to a plan, close with a reason; the file's path is shown. */
export function DocActions({ t, act, busy }: Props) {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const { promote, close } = docActions(t);
  const file = docFile(t);
  if (!file) return null;
  const submit = (e: FormEvent) => { e.preventDefault(); if (reason.trim()) void act(() => closeTask(t.id, reason.trim()), () => { setClosing(false); setReason(""); }); };
  return (
    <section aria-label="Document" className="flex flex-col gap-2">
      <p className="text-xs break-all text-muted-foreground">File <code className="rounded bg-muted px-1">{file}</code></p>
      <div className="flex flex-wrap gap-2">
        {promote && <Button size="sm" disabled={busy} onClick={() => void act(() => promoteTask(t.id))}>Promote to plan</Button>}
        {close && !closing && <Button variant="outline" size="sm" disabled={busy} onClick={() => setClosing(true)}>Close…</Button>}
      </div>
      {closing && (
        <form onSubmit={submit} className="flex flex-col gap-2">
          <textarea aria-label="Reason for closing" value={reason} maxLength={REASON_MAX} rows={2} required onChange={(e) => setReason(e.target.value)} placeholder="Why is this closed?" className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" size="sm" onClick={() => setClosing(false)}>Cancel</Button><Button type="submit" size="sm" disabled={busy || !reason.trim()}>Close with reason</Button></div>
        </form>
      )}
    </section>
  );
}
