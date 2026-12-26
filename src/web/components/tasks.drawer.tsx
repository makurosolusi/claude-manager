import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { SidePanel } from "@/components/side.panel.tsx";
import { giveTask, useTaskNotice } from "@/components/tasks.attention.tsx";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { DocActions } from "@/components/tasks.doc.actions.tsx";
import { KindChip, OwnerQuote, ParentChip, PlanProgress } from "@/components/tasks.card.docs.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { StatStrip } from "@/components/kpi.card.tsx";
import { addComment, fetchTask, sendBack, setPriority, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import { taskVerdict, type VerdictButton } from "@/lib/tasks.verdict.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { byLabel, minVsEst, priorityLabel, STATUS_LABEL, STATUS_TONE, tokensText } from "@/lib/tasks.view.ts";
import { fmtInt, fmtRelative, fmtTime } from "@/lib/format.ts";
import { RUN_SAY } from "@/components/tasks.card.run.tsx";
import { words } from "../../lang/lang.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { decisionText } from "@/lib/requests.words.ts";
import type { DecisionAct } from "../../tasks/requests.types.ts";
import { BOUNCE_WHY, TASK_COMMENT_MAX, taskRef, type Task, type TaskDetail, type TaskHistory, type TaskPriority } from "../../tasks/tasks.types.ts";

const H = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";
const PRIORITIES: TaskPriority[] = [0, 1, 2, 3];

const SAY = words(
  {
    ran: "Run started", ranAuto: "Run started automatically", created: "Created", comment: (text: string) => `Comment: ${text}`, status: (from: string, to: string) => `Status: ${from} → ${to}`, field: "Field", bounced: " (bounced back)",
    task: "Task", loading: "Loading…", links: "Kind and links", cost: "Cost", time: "Time", tokens: "Tokens", runs: "Runs", bounces: "Bounces", work: "Work", branch: "Branch",
    chat: "Open the manager's chat", removed: "The manager was removed.", noChat: "No chat linked.", evidence: "Evidence", resolved: (how: string) => `resolved: ${how}`,
    commits: (list: string) => `Commits: ${list}`, files: (n: number, list: string) => `${n} file${n === 1 ? "" : "s"}: ${list}`, subtasks: "Subtasks", owner: "Owner actions", priority: "Priority",
    commentLabel: "Comment", placeholder: "Comment for the manager", note: "Priority changes and comments reach the manager as a note. They are not orders to push or deploy.",
    history: "History", older: "Older history", nothingRan: "Nothing has run for this task yet.", unblocked: "Unblocked.", moved: "Moved to To do.", accepted: "Accepted.",
  },
  {
    ran: "Dijalankan", ranAuto: "Dijalankan otomatis", created: "Dibuat", comment: (text) => `Komentar: ${text}`, status: (from, to) => `Status: ${from} → ${to}`, field: "Isian", bounced: " (dikirim balik)",
    task: "Tugas", loading: "Memuat…", links: "Jenis dan link", cost: "Biaya", time: "Waktu", tokens: "Token", runs: "Run", bounces: "Dikirim balik", work: "Pekerjaan", branch: "Branch",
    chat: "Buka chat manager", removed: "Managernya sudah dihapus.", noChat: "Belum ada chat tertaut.", evidence: "Bukti", resolved: (how) => `diselesaikan: ${how}`,
    commits: (list) => `Commit: ${list}`, files: (n, list) => `${fmtInt(n)} file: ${list}`, subtasks: "Subtugas", owner: "Tindakan pemilik", priority: "Prioritas",
    commentLabel: "Komentar", placeholder: "Komentar untuk manager", note: "Perubahan prioritas dan komentar sampai ke manager sebagai catatan. Itu bukan perintah untuk push atau deploy.",
    history: "Riwayat", older: "Riwayat lebih lama", nothingRan: "Belum ada yang dijalankan untuk tugas ini.", unblocked: "Blokir dibuka.", moved: "Dipindahkan ke To do.", accepted: "Diterima.",
  },
);

/** The date a decision row's `ref` carries. */
function untilOf(ref: string | null | undefined): number | undefined {
  if (!ref) return undefined;
  try {
    return (JSON.parse(ref) as { until?: number }).until;
  } catch (err) {
    console.warn(`task drawer: decision ref is not JSON: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** A history row in words: "Status: todo → in progress", "Comment: …". */
export function historyText(h: TaskHistory): string {
  const t = SAY();
  if (h.kind === "created") return t.created;
  if (h.kind === "comment") return t.comment(h.new ?? "");
  // A run's value is the tool call's id: nothing a person reads.
  if (h.kind === "run") return h.why === "auto" ? t.ranAuto : t.ran;
  if (h.kind === "field" && h.field === "decision" && h.new) {
    const by = h.by.startsWith("owner:") ? "owner" : h.by.startsWith("manager:") ? "manager" : "host";
    return decisionText({ act: h.new as DecisionAct | "undo", by, until: untilOf(h.ref), why: h.why ?? undefined });
  }
  const label = (s: string) => (STATUS_LABEL() as Record<string, string>)[s] ?? s;
  const what = h.kind === "status" ? t.status(label(h.old ?? "—"), label(h.new ?? "—")) : h.kind === "field" ? `${h.field ?? t.field}: ${h.old ?? "—"} → ${h.new ?? "—"}` : `${h.kind}${h.new ? `: ${h.new}` : ""}`;
  return h.why ? `${what}${h.why === BOUNCE_WHY ? t.bounced : ` (${h.why})`}` : what;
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
  /** The task's life over time, when it was opened from a bar of the timeline. */
  life?: ReactNode;
  /** Every chat of every project; absent while not read, and the verdict then offers nothing that needs one. */
  managers?: readonly ManagerRow[];
  /** Privacy mode; unknown counts as on. */
  hidePaths?: boolean;
}

/** The task drawer: what it is, who works on it and what it cost, the evidence, and its history; the owner can change priority and comment. */
export function TaskDrawer({ taskId, onClose, readOnly, taskHref, chatHref, onChanged, now, life, managers, hidePaths }: Props) {
  const [d, setD] = useState<TaskDetail | null>(null);
  const [history, setHistory] = useState<TaskHistory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    if (taskId == null) return;
    fetchTask(taskId).then((r) => { setD(r); setHistory(r.history); setError(null); }, (e: unknown) => setError(whyFailed(e)));
  }, [taskId]);
  /** The note of an open "Send back" box; null when it is closed. */
  const [back, setBack] = useState<string | null>(null);
  const changed = () => { load(); onChanged(); };
  const { show, toasts } = useTaskNotice(changed);
  useEffect(() => { setD(null); setHistory([]); setError(null); setText(""); setBack(null); load(); }, [load]);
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
  const say = SAY();
  const status = STATUS_LABEL();
  const verdict = d && taskVerdict({ task: d.task, history, runs: d.runs }, managers, now, hidePaths);
  const press = (b: VerdictButton) => {
    const task = d!.task;
    const ref = taskRef(task.id);
    const done = (textSaid: string, undo: () => Promise<unknown>) => () => show({ ref, tone: "success", text: textSaid, undo });
    if (b.act === "unblock") void act(() => setStatus(task.id, "todo", "blocked"), done(say.unblocked, () => setStatus(task.id, "blocked", "todo", true)));
    else if (b.act === "move") void act(() => setStatus(task.id, "todo", "backlog"), done(say.moved, () => setStatus(task.id, "backlog", "todo", true)));
    else if (b.act === "accept") void act(() => setStatus(task.id, "done", "review"), done(say.accepted, () => setStatus(task.id, "review", "done", true)));
    else if (b.act === "sendBack") setBack("");
    else void act(async () => show(await giveTask(task, b.managerId!, task.managerId, managers!)));
  };
  const verdictButton = (b: VerdictButton, i: number) => {
    const style = { size: "sm", variant: i === 0 ? "default" : "outline" } as const;
    // Open chat and Start a manager only go somewhere else; the rest write, so a read-only dashboard has none of them.
    if (b.act === "chat") return chat && <a key={b.act} href={chat} className={buttonVariants(style)}>{b.label}</a>;
    if (readOnly) return null;
    if (b.act === "start") return <a key={b.act} href={workspaceHref(d!.task.cwd)} className={buttonVariants(style)}>{b.label}</a>;
    return <Button key={b.act} {...style} disabled={busy} onClick={() => press(b)}>{b.label}</Button>;
  };
  return (
    <>
    {toasts}
    <SidePanel open={taskId != null} title={t ? `${taskRef(t.id)} ${cardTitle(t)}` : taskId != null ? taskRef(taskId) : say.task} description={t && <span className="flex flex-wrap items-center gap-1"><ToneBadge tone={STATUS_TONE[t.status]}>{status[t.status]}</ToneBadge><TaskChips t={t} now={now} /></span>} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        {!d && !error && <div role="status" aria-label={say.loading} className="h-5 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />}
        {t && d && verdict && (
          <>
            <VerdictLine level={verdict.level} title={verdict.title} line=""
              action={back === null && <span className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">{verdict.buttons.map(verdictButton)}</span>} />
            {back !== null && (
              <SendBackForm note={back} onNote={setBack} busy={busy} onCancel={() => setBack(null)} onEsc={() => setBack(null)}
                onSend={(note) => void act(() => sendBack(t.id, note), () => setBack(null))} />
            )}
            {/* A blocked task's reason is in its verdict; the host's own text stays in the history below. */}
            {t.why && t.status !== "blocked" && <p className="text-tone-danger-fg">{taskWhy(t.why)}</p>}
            {life}
            {(t.kind || t.parentId != null) && (
              <section aria-label={say.links}className="flex flex-col gap-2">
                <span className="flex flex-wrap items-center gap-2"><KindChip t={t} /><ParentChip t={t} href={taskHref} /></span>
                <PlanProgress t={{ kind: t.kind, subtasks: d.subtasks.length, subtasksDone: d.subtasks.filter((s) => s.status === "done").length }} />
                <OwnerQuote t={t} history={history} />
                {!readOnly && <DocActions t={t} act={act} busy={busy} />}
              </section>
            )}
            {t.body && <p className="break-words whitespace-pre-wrap">{t.body}</p>}
            <section aria-label={say.work} className="flex flex-col gap-1">
              <h3 className={H}>{say.work}</h3>
              {t.branch && <p>{say.branch} <code className="rounded bg-muted px-1 text-xs break-all">{t.branch}</code></p>}
              {chat ? <a href={chat} className="inline-flex min-h-11 items-center gap-1.5 self-start text-primary underline-offset-2 hover:underline sm:min-h-8"><MessageSquare aria-hidden className="size-4" />{say.chat}</a>
                : <p className="text-muted-foreground">{t.why === "manager removed" ? say.removed : say.noChat}</p>}
              {d.runs.map((r) => <p key={`${r.managerId}:${r.runKey}`} className="text-xs text-muted-foreground">{r.name ?? r.role}{r.model ? ` · ${r.model}` : ""} · {r.outcome ? RUN_SAY().outcome[r.outcome] : r.wstatus} ·{fmtRelative(new Date(r.startedAt).toISOString(), now)}</p>)}
            </section>
            {d.evidence.length > 0 && (
              <section aria-label={say.evidence} className="flex flex-col gap-2">
                <h3 className={H}>{say.evidence}</h3>
                {d.evidence.map((e) => (
                  <div key={e.rid} className="rounded-md border p-2">
                    <div className="flex flex-wrap items-center gap-1"><ToneBadge tone={e.need === "none" ? "success" : "warning"}>{e.label}</ToneBadge>{e.resolved && <span className="text-xs text-muted-foreground">{say.resolved(e.resolved.how)}</span>}</div>
                    {e.commits.length > 0 && <p className="mt-1 text-xs break-all text-muted-foreground">{say.commits(e.commits.map((c) => c.slice(0, 8)).join(", "))}</p>}
                    {e.files.length > 0 && <p className="text-xs break-all text-muted-foreground">{say.files(e.files.length, e.files.slice(0, 5).join(", "))}</p>}
                  </div>
                ))}
              </section>
            )}
            {d.subtasks.length > 0 && (
              <section aria-label={say.subtasks} className="flex flex-col gap-1">
                <h3 className={H}>{say.subtasks}</h3>
                <ul>{d.subtasks.map((s) => <li key={s.id}><a href={taskHref(s.id)} className="flex min-h-11 items-center gap-2 hover:underline sm:min-h-8"><ToneBadge tone={STATUS_TONE[s.status]}>{status[s.status]}</ToneBadge><span className="font-mono text-xs">{taskRef(s.id)}</span>{s.title}</a></li>)}</ul>
              </section>
            )}
            {!readOnly && (
              <section aria-label={say.owner} className="flex flex-col gap-2">
                <label className="flex items-center gap-2"><span className={H}>{say.priority}</span>
                  <Select label={say.priority} value={t.priority} disabled={busy} onChange={(e) => void act(() => setPriority(t.id, Number(e.target.value) as TaskPriority))}>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
                  </Select>
                </label>
                <form onSubmit={submit} className="flex flex-col gap-2">
                  <textarea aria-label={say.commentLabel} value={text} maxLength={TASK_COMMENT_MAX} onChange={(e) => setText(e.target.value)} rows={2} placeholder={say.placeholder}className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
                  <Button type="submit" size="sm" disabled={busy || !text.trim()} className="self-end">{say.commentLabel}</Button>
                </form>
                <p className="text-xs text-muted-foreground">{say.note}</p>
              </section>
            )}
            <section aria-label={say.history} className="flex flex-col gap-2">
              <h3 className={H}>{say.history}</h3>
              <ol className="flex flex-col gap-2 border-l pl-3">
                {history.map((h) => (
                  <li key={h.id}><p className="break-words">{historyText(h)}</p><p className="text-xs text-muted-foreground">{byLabel(h.by)} · <time dateTime={new Date(h.at).toISOString()}>{fmtTime(new Date(h.at).toISOString(), now)}</time></p></li>
                ))}
              </ol>
              {d.historyNext != null && <Button variant="outline" size="sm" onClick={older} className="self-start">{say.older}</Button>}
            </section>
            {d.runs.length === 0 && d.bounces === 0 && t.estMin == null ? <p className="text-muted-foreground">{say.nothingRan}</p> : (
              <StatStrip label={say.cost} items={[
                { label: say.time, value: minVsEst(minutes, t.estMin) }, { label: say.tokens, value: tokensText(runTokens) },
                { label: say.runs, value: String(d.runs.length) }, { label: say.bounces, value: String(d.bounces) },
              ]} />
            )}
          </>
        )}
      </div>
    </SidePanel>
    </>
  );
}
