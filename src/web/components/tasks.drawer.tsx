import { useCallback, useEffect, useState, type FormEvent } from "react";
import { MessageSquare } from "lucide-react";
import { SidePanel } from "@/components/side.panel.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { DocActions } from "@/components/tasks.doc.actions.tsx";
import { KindChip, OwnerQuote, ParentChip, PlanProgress } from "@/components/tasks.card.docs.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { addComment, fetchTask, setPriority, whyFailed } from "@/lib/tasks.client.ts";
import { byLabel, minVsEst, STATUS_LABEL, STATUS_TONE, tokensText } from "@/lib/tasks.view.ts";
import { fmtRelative, fmtTime } from "@/lib/format.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { BOUNCE_WHY, PRIORITY_LABELS, TASK_COMMENT_MAX, taskRef, type Task, type TaskDetail, type TaskHistory, type TaskPriority } from "../../tasks/tasks.types.ts";

const H = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";
const PRIORITIES: TaskPriority[] = [0, 1, 2, 3];

/** A history row in words: "Status: todo → in progress", "Comment: …". */
export function historyText(h: TaskHistory): string {
  if (h.kind === "created") return "Created";
  if (h.kind === "comment") return `Comment: ${h.new ?? ""}`;
  const what = h.kind === "status" ? `Status: ${h.old ?? "—"} → ${h.new ?? "—"}` : h.kind === "field" ? `${h.field ?? "Field"}: ${h.old ?? "—"} → ${h.new ?? "—"}` : `${h.kind}${h.new ? `: ${h.new}` : ""}`;
  return h.why ? `${what}${h.why === BOUNCE_WHY ? " (bounced back)" : ` (${h.why})`}` : what;
}

interface Props {
  /** The open task, or null when the drawer is closed. */
  taskId: number | null;
  onClose: () => void;
  /** No priority and comment controls (read-only dashboard). */
  readOnly: boolean;
  taskHref: (id: number) => string;
  chatHref: (t: Task) => string | null;
  /** A write went through: the board reads again. */
  onChanged: () => void;
  now: number;
}

/** The task drawer: what it is, who works on it and what it cost, the evidence, and its history; the owner can change priority and comment. */
export function TaskDrawer({ taskId, onClose, readOnly, taskHref, chatHref, onChanged, now }: Props) {
  const [d, setD] = useState<TaskDetail | null>(null);
  const [history, setHistory] = useState<TaskHistory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    if (taskId == null) return;
    fetchTask(taskId).then((r) => { setD(r); setHistory(r.history); setError(null); }, (e: unknown) => setError(whyFailed(e)));
  }, [taskId]);
  useEffect(() => { setD(null); setHistory([]); setError(null); setText(""); load(); }, [load]);
  const act = async (run: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    setError(null);
    try { await run(); then?.(); load(); onChanged(); } catch (e) { setError(whyFailed(e)); } finally { setBusy(false); }
  };
  const older = () => { if (d?.historyNext != null) fetchTask(d.task.id, d.historyNext).then((r) => { setHistory((h) => [...h, ...r.history]); setD((cur) => (cur ? { ...cur, historyNext: r.historyNext } : cur)); }, (e: unknown) => setError(whyFailed(e))); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (d && text.trim()) void act(() => addComment(d.task.id, text.trim()), () => setText("")); };
  const t = d?.task;
  const chat = t ? chatHref(t) : null;
  const minutes = d?.runs.reduce((n, r) => n + Math.round(((r.endedAt ?? now) - r.startedAt) / 60_000), 0) ?? null;
  const runTokens = d?.runs.some((r) => r.tokens != null) ? d.runs.reduce((n, r) => n + (r.tokens ?? 0), 0) : null;
  return (
    <SidePanel open={taskId != null} title={t ? `${taskRef(t.id)} ${cardTitle(t)}` : taskId != null ? taskRef(taskId) : "Task"} description={t && <span className="flex flex-wrap items-center gap-1"><ToneBadge tone={STATUS_TONE[t.status]}>{STATUS_LABEL[t.status]}</ToneBadge><TaskChips t={t} now={now} /></span>} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        {!d && !error && <p role="status" className="text-muted-foreground">Loading…</p>}
        {t && d && (
          <>
            {/* The host's own text stays in the history below. */}
            {t.why && <p className="text-tone-danger-fg">{taskWhy(t.why)}</p>}
            {(t.kind || t.parentId != null) && (
              <section aria-label="Kind and links" className="flex flex-col gap-2">
                <span className="flex flex-wrap items-center gap-2"><KindChip t={t} /><ParentChip t={t} href={taskHref} /></span>
                <PlanProgress t={{ kind: t.kind, subtasks: d.subtasks.length, subtasksDone: d.subtasks.filter((s) => s.status === "done").length }} />
                <OwnerQuote t={t} history={history} />
                {!readOnly && <DocActions t={t} act={act} busy={busy} />}
              </section>
            )}
            {t.body && <p className="break-words whitespace-pre-wrap">{t.body}</p>}
            <section aria-label="Cost" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([["Time", minVsEst(minutes, t.estMin)], ["Tokens", tokensText(runTokens)], ["Runs", String(d.runs.length)], ["Bounces", String(d.bounces)]] as const).map(([k, v]) => (
                <div key={k} className="rounded-md border p-2"><div className="text-xs text-muted-foreground">{k}</div><div className="font-medium">{v}</div></div>
              ))}
            </section>
            <section aria-label="Work" className="flex flex-col gap-1">
              <h3 className={H}>Work</h3>
              {t.branch && <p>Branch <code className="rounded bg-muted px-1 text-xs break-all">{t.branch}</code></p>}
              {chat ? <a href={chat} className="inline-flex min-h-11 items-center gap-1.5 self-start text-primary underline-offset-2 hover:underline sm:min-h-8"><MessageSquare aria-hidden className="size-4" />Open the manager's chat</a>
                : <p className="text-muted-foreground">{t.why === "manager removed" ? "The manager was removed." : "No chat linked."}</p>}
              {d.runs.map((r) => <p key={`${r.managerId}:${r.runKey}`} className="text-xs text-muted-foreground">{r.name ?? r.role}{r.model ? ` · ${r.model}` : ""} · {r.outcome ?? r.wstatus} · {fmtRelative(new Date(r.startedAt).toISOString(), now)}</p>)}
            </section>
            {d.evidence.length > 0 && (
              <section aria-label="Evidence" className="flex flex-col gap-2">
                <h3 className={H}>Evidence</h3>
                {d.evidence.map((e) => (
                  <div key={e.rid} className="rounded-md border p-2">
                    <div className="flex flex-wrap items-center gap-1"><ToneBadge tone={e.need === "none" ? "success" : "warning"}>{e.label}</ToneBadge>{e.resolved && <span className="text-xs text-muted-foreground">resolved: {e.resolved.how}</span>}</div>
                    {e.commits.length > 0 && <p className="mt-1 text-xs break-all text-muted-foreground">Commits: {e.commits.map((c) => c.slice(0, 8)).join(", ")}</p>}
                    {e.files.length > 0 && <p className="text-xs break-all text-muted-foreground">{e.files.length} file{e.files.length === 1 ? "" : "s"}: {e.files.slice(0, 5).join(", ")}</p>}
                  </div>
                ))}
              </section>
            )}
            {d.subtasks.length > 0 && (
              <section aria-label="Subtasks" className="flex flex-col gap-1">
                <h3 className={H}>Subtasks</h3>
                <ul>{d.subtasks.map((s) => <li key={s.id}><a href={taskHref(s.id)} className="flex min-h-11 items-center gap-2 hover:underline sm:min-h-8"><ToneBadge tone={STATUS_TONE[s.status]}>{STATUS_LABEL[s.status]}</ToneBadge><span className="font-mono text-xs">{taskRef(s.id)}</span>{s.title}</a></li>)}</ul>
              </section>
            )}
            {!readOnly && (
              <section aria-label="Owner actions" className="flex flex-col gap-2">
                <label className="flex items-center gap-2"><span className={H}>Priority</span>
                  <select aria-label="Priority" value={t.priority} disabled={busy} onChange={(e) => void act(() => setPriority(t.id, Number(e.target.value) as TaskPriority))} className="h-9 rounded-md border bg-background px-2 max-sm:min-h-11">
                    {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
                  </select>
                </label>
                <form onSubmit={submit} className="flex flex-col gap-2">
                  <textarea aria-label="Comment" value={text} maxLength={TASK_COMMENT_MAX} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Comment for the manager" className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
                  <Button type="submit" size="sm" disabled={busy || !text.trim()} className="self-end">Comment</Button>
                </form>
                <p className="text-xs text-muted-foreground">Priority changes and comments reach the manager as a note. They are not orders to push or deploy.</p>
              </section>
            )}
            <section aria-label="History" className="flex flex-col gap-2">
              <h3 className={H}>History</h3>
              <ol className="flex flex-col gap-2 border-l pl-3">
                {history.map((h) => (
                  <li key={h.id}><p className="break-words">{historyText(h)}</p><p className="text-xs text-muted-foreground">{byLabel(h.by)} · <time dateTime={new Date(h.at).toISOString()}>{fmtTime(new Date(h.at).toISOString(), now)}</time></p></li>
                ))}
              </ol>
              {d.historyNext != null && <Button variant="outline" size="sm" onClick={older} className="self-start">Older history</Button>}
            </section>
          </>
        )}
      </div>
    </SidePanel>
  );
}
