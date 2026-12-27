// What a task's details show and do, shared by the Tasks page's drawer and the Workspace's task window.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ClipboardCheck, History, Info, ListTree, MessageSquare, ShieldCheck, ShieldQuestion } from "lucide-react";
import { TASK_ACT_ICON, TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import { PanelSection } from "@/components/panel.section.tsx";
import { ProofSection } from "@/components/proof.section.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { giveTask, useTaskNotice } from "@/components/tasks.attention.tsx";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { DocActions } from "@/components/tasks.doc.actions.tsx";
import { KindChip, OwnerQuote, ParentChip, PlanProgress } from "@/components/tasks.card.docs.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { MergeChip } from "@/components/tasks.board.tsx";
import { quoteIsBody } from "@/lib/tasks.docs.ts";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { StatStrip } from "@/components/kpi.card.tsx";
import { RUN_SAY } from "@/components/tasks.card.run.tsx";
import { addComment, fetchTask, sendBack, setPriority, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import { taskVerdict, type VerdictButton } from "@/lib/tasks.verdict.ts";
import { byLabel, minVsEst, priorityLabel, STATUS_LABEL, STATUS_TONE, tokensText } from "@/lib/tasks.view.ts";
import { fmtInt, fmtRelative, fmtTime } from "@/lib/format.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { finishedIds } from "@/lib/overview.suggest.ts";
import { decisionText } from "@/lib/requests.words.ts";
import { Asked } from "@/components/requests.details.tsx";
import { readDetail } from "@/lib/requests.store.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { withoutMarks } from "../../attachments/picture.marks.ts";
import { FilesError } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { DecisionAct } from "../../tasks/requests.types.ts";
import { BOUNCE_WHY, TASK_COMMENT_MAX, TASKS_TICK_MS, taskRef, type Task, type TaskDetail, type TaskHistory, type TaskPriority } from "../../tasks/tasks.types.ts";

const H = "text-xs font-medium text-muted-foreground";
const H_ICON = `${H} flex items-center gap-1.5`;
const PRIORITIES: TaskPriority[] = [0, 1, 2, 3];

const SAY = words(
  {
    ran: "Run started", ranAuto: "Run started automatically", created: "Created", comment: (text: string) => `Comment: ${text}`, status: (from: string, to: string) => `Status: ${from} → ${to}`, field: "Field", bounced: " (not right yet)", yourBounce: " (you marked it not right yet)",
    links: "Kind and links", cost: "Cost", time: "Time", tokens: "Tokens", runs: "Runs", bounces: "Not right yet", work: "Work", branch: "Branch",
    chat: "Open the manager's chat", removed: "The manager was removed.", noChat: "No chat linked.", evidence: "Evidence", resolved: (how: string) => `resolved: ${how}`,
    commits: (list: string) => `Commits: ${list}`, files: (n: number, list: string) => `${n} file${n === 1 ? "" : "s"}: ${list}`, subtasks: "Subtasks", owner: "Owner actions", priority: "Priority",
    commentLabel: "Comment", placeholder: "Comment for the manager", note: "Priority changes and comments reach the manager as a note. They are not orders to push or deploy.",
    history: "History", older: "Older history", nothingRan: "Nothing has run for this task yet.", unblocked: "Unblocked.", moved: "Moved to To do.", accepted: "You marked it done.", details: "Details",
  },
  {
    ran: "Dijalankan", ranAuto: "Dijalankan otomatis", created: "Dibuat", comment: (text) => `Komentar: ${text}`, status: (from, to) => `Status: ${from} → ${to}`, field: "Isian", bounced: " (belum beres)", yourBounce: " (Anda menandai belum beres)",
    links: "Jenis dan link", cost: "Biaya", time: "Waktu", tokens: "Token", runs: "Run", bounces: "Belum beres", work: "Pekerjaan", branch: "Branch",
    chat: "Buka chat manager", removed: "Managernya sudah dihapus.", noChat: "Belum ada chat tertaut.", evidence: "Bukti", resolved: (how) => `diselesaikan: ${how}`,
    commits: (list) => `Commit: ${list}`, files: (n, list) => `${fmtInt(n)} file: ${list}`, subtasks: "Subtugas", owner: "Tindakan pemilik", priority: "Prioritas",
    commentLabel: "Komentar", placeholder: "Komentar untuk manager", note: "Perubahan prioritas dan komentar sampai ke manager sebagai catatan. Itu bukan perintah untuk push atau deploy.",
    history: "Riwayat", older: "Riwayat lebih lama", nothingRan: "Belum ada yang dijalankan untuk tugas ini.", unblocked: "Blokir dibuka.", moved: "Dipindahkan ke To do.", accepted: "Anda menandai beres.", details: "Rincian",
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
  // His words here go without their marks: the pictures show with the words above.
  if (h.kind === "comment") return t.comment(h.why?.startsWith("owner request") ? withoutMarks(h.new ?? "") : h.new ?? "");
  // A run's value is the tool call's id: nothing a person reads.
  if (h.kind === "run") return h.why === "auto" ? t.ranAuto : t.ran;
  if (h.kind === "field" && h.field === "decision" && h.new) {
    const by = h.by.startsWith("owner:") ? "owner" : h.by.startsWith("manager:") ? "manager" : "host";
    return decisionText({ act: h.new as DecisionAct | "undo", by, until: untilOf(h.ref), why: h.why ?? undefined });
  }
  const label = (s: string) => (STATUS_LABEL() as Record<string, string>)[s] ?? s;
  const what = h.kind === "status" ? t.status(label(h.old ?? "—"), label(h.new ?? "—")) : h.kind === "field" ? `${h.field ?? t.field}: ${h.old ?? "—"} → ${h.new ?? "—"}` : `${h.kind}${h.new ? `: ${h.new}` : ""}`;
  // The host bounces work too (a failed review), so "you" only for his own move.
  const bounce = /^(owner|telegram):/.test(h.by) ? t.yourBounce : t.bounced;
  return h.why ? `${what}${h.why === BOUNCE_WHY ? bounce : ` (${h.why})`}` : what;
}

/** A request's description and his words on it, pictures included; until they are read (or if they cannot be), the card's quote. */
function HisWords({ t, history }: { t: Task; history: readonly TaskHistory[] }) {
  const hidePaths = usePrivacy();
  const messages = useDockRead(() => readDetail(t.id), { on: true, ms: 0, key: String(t.id), stamp: String(t.updatedAt), name: "card:task.messages" }).data?.messages;
  const same = quoteIsBody(t, history);
  return (
    <>
      {t.body && !same && <p className="break-words whitespace-pre-wrap">{t.body}</p>}
      {messages?.length
        ? <div className="-mx-3 -mt-3"><Asked messages={messages} title={t.title} hidePaths={hidePaths} /></div>
        : same ? <p className="break-words whitespace-pre-wrap">{withoutMarks(t.body)}</p> : <OwnerQuote t={t} history={history} />}
    </>
  );
}

/** What the owner has typed for one task and not sent: kept while another task is looked at. */
export interface TaskDraft { text: string; /** The "Send back" note; null when that box is closed. */ back: string | null }

interface Options {
  onChanged: () => void;
  now: number;
  /** Every chat of every project; absent while not read, and the verdict then offers nothing that needs one. */
  managers?: readonly ManagerRow[];
  /** Privacy mode; unknown counts as on. */
  hidePaths?: boolean;
  drafts?: Map<number, TaskDraft>;
  /** Read again while the tab is visible. */
  live?: boolean;
}

/** One task read from the server, with its writes and what the owner is typing for it. */
export function useTaskDetail(taskId: number | null, { onChanged, now, managers, hidePaths, drafts, live }: Options) {
  const [read, setD] = useState<TaskDetail | null>(null);
  const [history, setHistory] = useState<TaskHistory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [draft, setDraft] = useState<TaskDraft & { id: number | null }>({ id: null, text: "", back: null });
  const [busy, setBusy] = useState(false);
  const wanted = useRef(taskId);
  wanted.current = taskId;
  // The task read before is never shown under the next one's number.
  const d = read?.task.id === taskId ? read : null;
  const load = useCallback(() => {
    if (taskId == null) return;
    fetchTask(taskId).then((r) => {
      if (wanted.current !== taskId) return;
      setD((cur) => (cur?.task.id === taskId && cur.historyNext !== r.historyNext ? { ...r, historyNext: cur.historyNext } : r));
      // Older pages already asked for stay under the newest one.
      setHistory((h) => [...r.history, ...h.filter((o) => o.taskId === taskId && !r.history.some((n) => n.id === o.id) && o.id < (r.history.at(-1)?.id ?? 0))]);
      setError(null);
      setGone(false);
    }, (e: unknown) => {
      if (wanted.current !== taskId) return;
      setGone(e instanceof FilesError && e.status === 404);
      setError(whyFailed(e));
    });
  }, [taskId]);
  const changed = () => { load(); onChanged(); };
  const { show, toasts } = useTaskNotice(changed);
  useEffect(() => {
    setD(null); setHistory([]); setError(null); setGone(false);
    setDraft({ id: taskId, ...((taskId != null && drafts?.get(taskId)) || { text: "", back: null }) });
    load();
    return live && taskId != null ? startVisiblePoll(load, TASKS_TICK_MS) : undefined;
  }, [load]);
  const own = draft.id === taskId ? draft : { id: taskId, text: "", back: null };
  const write = (next: Partial<TaskDraft>) => {
    const value = { text: own.text, back: own.back, ...next };
    if (taskId != null) drafts?.set(taskId, value);
    setDraft({ id: taskId, ...value });
  };
  const setText = (text: string) => write({ text });
  const setBack = (back: string | null) => write({ back });
  const act = async (run: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    setError(null);
    try { await run(); then?.(); load(); onChanged(); } catch (e) { setError(whyFailed(e)); } finally { setBusy(false); }
  };
  const older = () => { if (d?.historyNext != null) fetchTask(d.task.id, d.historyNext).then((r) => { setHistory((h) => [...h, ...r.history]); setD((cur) => (cur ? { ...cur, historyNext: r.historyNext } : cur)); }, (e: unknown) => setError(whyFailed(e))); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (d && own.text.trim()) void act(() => addComment(d.task.id, own.text.trim()), () => setText("")); };
  // The same list as the row's: a finished task in "Needs you" is his to check.
  const his = finishedIds(useNeeds().view);
  const verdict = d && taskVerdict({ ...d, history },managers, now, hidePaths, his.has(taskRef(d.task.id)));
  const press = (b: VerdictButton) => {
    const say = SAY();
    const task = d!.task;
    const ref = taskRef(task.id);
    const done = (textSaid: string, undo: () => Promise<unknown>) => () => show({ ref, tone: "success", text: textSaid, undo });
    if (b.act === "unblock") void act(() => setStatus(task.id, "todo", "blocked"), done(say.unblocked, () => setStatus(task.id, "blocked", "todo", true)));
    else if (b.act === "move") void act(() => setStatus(task.id, "todo", "backlog"), done(say.moved, () => setStatus(task.id, "backlog", "todo", true)));
    else if (b.act === "accept") void act(() => setStatus(task.id, "done", "review"), done(say.accepted, () => setStatus(task.id, "review", "done", true)));
    else if (b.act === "sendBack") setBack("");
    else void act(async () => show(await giveTask(task, b.managerId!, task.managerId, managers!)));
  };
  return { d, history, error, gone, text: own.text, back: own.back, busy, setText, setBack, load, act, older, submit, press, verdict, toasts };
}

export type TaskController = ReturnType<typeof useTaskDetail>;

/** The verdict's buttons; the first is the main one. */
export function TaskButtons({ c, chat, readOnly }: { c: TaskController; chat: string | null; readOnly: boolean }) {
  return c.verdict?.buttons.map((b, i) => {
    const style = { size: "sm", variant: i === 0 && !c.verdict!.quiet ? "default" : "outline" } as const;
    // Open chat and Start a manager only go somewhere else; the rest write, so a read-only dashboard has none of them.
    if (b.act === "chat") return chat && <a key={b.act} href={chat} className={buttonVariants(style)}>{b.label}</a>;
    if (readOnly) return null;
    if (b.act === "start") return <a key={b.act} href={workspaceHref(c.d!.task.cwd)} className={buttonVariants(style)}>{b.label}</a>;
    const Icon = TASK_ACT_ICON[b.act];
    return <Button key={b.act} {...style} disabled={c.busy} onClick={() => c.press(b)}>{Icon && <Icon aria-hidden />}{b.label}</Button>;
  });
}

interface BodyProps {
  c: TaskController;
  chat: string | null;
  readOnly: boolean;
  taskHref: (id: number) => string;
  now: number;
  /** The task's life over time, when it was opened from a bar of the timeline. */
  life?: ReactNode;
  /** The window: the technical parts stand last, folded under "Details". */
  folded?: boolean;
  /** The task a way back is already shown to: its parent link would say it twice. */
  backTo?: number | null;
  /** The parent's title, when it was read before. */
  parentName?: string;
}

/** Everything about a read task below its verdict. */
export function TaskBody({ c, chat, readOnly, taskHref, now, life, folded, backTo, parentName }: BodyProps) {
  const say = SAY();
  const d = c.d!;
  const t: Task = d.task;
  const hidePaths = usePrivacy();
  const parent = t.parentId != null && t.parentId !== backTo;
  const status = STATUS_LABEL();
  const minutes = d.runs.reduce((n, r) => n + Math.round(((r.endedAt ?? now) - r.startedAt) / 60_000), 0);
  const runTokens = d.runs.some((r) => r.tokens != null) ? d.runs.reduce((n, r) => n + (r.tokens ?? 0), 0) : null;
  const technical = (
    <>
      <section aria-label={say.work} className="flex flex-col gap-1">
        <h3 className={H_ICON}><Activity aria-hidden className="size-3.5 shrink-0" />{say.work}</h3>
        {t.branch && <p>{say.branch} <code className="rounded bg-muted px-1 text-xs break-all">{t.branch}</code></p>}
        {chat ? <a href={chat} className="inline-flex min-h-11 items-center gap-1.5 self-start text-primary underline-offset-2 hover:underline sm:min-h-8"><MessageSquare aria-hidden className="size-4" />{say.chat}</a>
          : <p className="text-muted-foreground">{t.why === "manager removed" ? say.removed : say.noChat}</p>}
        {d.runs.map((r) => <p key={`${r.managerId}:${r.runKey}`} className="text-xs text-muted-foreground">{r.name ?? r.role}{r.model ? ` · ${r.model}` : ""} · {r.outcome ? RUN_SAY().outcome[r.outcome] : r.wstatus} · <RelativeTime iso={new Date(r.startedAt).toISOString()} clock /></p>)}
      </section>
      {d.evidence.length > 0 && (
        <section aria-label={say.evidence} className="flex flex-col gap-2">
          <h3 className={H_ICON}><ClipboardCheck aria-hidden className="size-3.5 shrink-0" />{say.evidence}</h3>
          {d.evidence.map((e) => (
            <div key={e.rid} className="rounded-md bg-foreground/[0.04] p-2">
              <div className="flex flex-wrap items-center gap-1"><ToneBadge tone={e.need === "none" ? "success" : "warning"} icon={e.need === "none" ? ShieldCheck : ShieldQuestion}>{e.label}</ToneBadge>{e.resolved && <span className="text-xs text-muted-foreground">{say.resolved(e.resolved.how)}</span>}</div>
              {e.commits.length > 0 && <p className="mt-1 text-xs break-all text-muted-foreground">{say.commits(e.commits.map((x) => x.slice(0, 8)).join(", "))}</p>}
              {e.files.length > 0 && <p className="text-xs break-all text-muted-foreground">{say.files(e.files.length, e.files.slice(0, 5).join(", "))}</p>}
            </div>
          ))}
        </section>
      )}
    </>
  );
  const subtasks = d.subtasks.length > 0 && (
    <section aria-label={say.subtasks} className="flex flex-col gap-1">
      <h3 className={H_ICON}><ListTree aria-hidden className="size-3.5 shrink-0" />{say.subtasks}</h3>
      <ul>{d.subtasks.map((s) => <li key={s.id}><a href={taskHref(s.id)} className="flex min-h-11 items-center gap-2 hover:underline sm:min-h-8"><ToneBadge tone={STATUS_TONE[s.status]} icon={TASK_STATUS_ICON[s.status]}>{status[s.status]}</ToneBadge><span className="shrink-0 font-mono text-xs whitespace-nowrap">{taskRef(s.id)}</span>{s.title}</a></li>)}</ul>
    </section>
  );
  const priority = !readOnly && (
    <label className="flex items-center gap-2"><span className={H}>{say.priority}</span>
      <Select label={say.priority} value={t.priority} disabled={c.busy} onChange={(e) => void c.act(() => setPriority(t.id, Number(e.target.value) as TaskPriority))}>
        {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
      </Select>
    </label>
  );
  const note = !readOnly && <p className="text-xs text-muted-foreground">{say.note}</p>;
  // In the window the box is one line until he is in it or has typed; typed text keeps it tall, so its button never moves under the pointer.
  const comment = !readOnly && (
    <form onSubmit={c.submit} className="flex flex-col gap-2">
      <textarea aria-label={say.commentLabel} value={c.text} maxLength={TASK_COMMENT_MAX} onChange={(e) => c.setText(e.target.value)} rows={!folded ? 2 : c.text ? 3 : 1} placeholder={say.placeholder}
        className={`rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 ${folded ? "resize-none focus:min-h-20" : ""}`} />
      {(!folded || c.text.trim() !== "") && <Button type="submit" size="sm" disabled={c.busy || !c.text.trim()} className="self-end">{say.commentLabel}</Button>}
    </form>
  );
  const owner = !readOnly && <section aria-label={say.owner} className="flex flex-col gap-2">{priority}{comment}{note}</section>;
  const past = (
    <>
      <section aria-label={say.history} className="flex flex-col gap-2">
        <h3 className={H_ICON}><History aria-hidden className="size-3.5 shrink-0" />{say.history}</h3>
        <ol className="flex flex-col gap-2 border-l pl-3">
          {c.history.map((h) => (
            <li key={h.id}><p className="break-words">{historyText(h)}</p><p className="text-xs text-muted-foreground">{byLabel(h.by)} · <time dateTime={new Date(h.at).toISOString()}>{fmtTime(new Date(h.at).toISOString(), now)}</time></p></li>
          ))}
        </ol>
        {d.historyNext != null && <Button variant="outline" size="sm" onClick={c.older} className="self-start">{say.older}</Button>}
      </section>
      {d.runs.length === 0 && d.bounces === 0 && t.estMin == null ? <p className="text-muted-foreground">{say.nothingRan}</p> : (
        <StatStrip label={say.cost} items={[
          { label: say.time, value: minVsEst(minutes, t.estMin) }, { label: say.tokens, value: tokensText(runTokens) },
          { label: say.runs, value: String(d.runs.length) }, { label: say.bounces, value: String(d.bounces) },
        ]} />
      )}
    </>
  );
  return (
    <>
      {c.back !== null && (
        <SendBackForm note={c.back} onNote={c.setBack} busy={c.busy} onCancel={() => c.setBack(null)} onEsc={() => c.setBack(null)}
          onSend={(note) => void c.act(() => sendBack(t.id, note), () => c.setBack(null))} />
      )}
      {/* A blocked task's reason is in its verdict; the host's own text stays in the history below. */}
      {t.why && t.status !== "blocked" && <p className="text-tone-danger-fg">{taskWhy(t.why)}</p>}
      {life}
      {(t.kind || parent) && (
        <section aria-label={say.links}className="flex flex-col gap-2">
          <span className="flex flex-wrap items-center gap-2"><KindChip t={t} />{parent && <ParentChip t={t} href={taskHref} name={parentName} />}</span>
          <PlanProgress t={{ kind: t.kind, subtasks: d.subtasks.length, subtasksDone: d.subtasks.filter((s) => s.status === "done").length }} />
          {!readOnly && <DocActions t={t} act={c.act} busy={c.busy} />}
        </section>
      )}
      {t.kind === "request" && t.source === "owner" && t.parentId == null
        ? <HisWords key={`words:${t.id}`} t={t} history={c.history} />
        : <>
          {t.kind && !quoteIsBody(t, c.history) && <OwnerQuote t={t} history={c.history} />}
          {t.body && <p className="break-words whitespace-pre-wrap">{t.body}</p>}
        </>}
      <ProofSection key={`proof:${t.id}`} proofs={d.proofs} finished={t.status === "done" || t.status === "review"} hidePaths={hidePaths} />
      {folded ? (
        <>
          {subtasks}
          {comment}
          <PanelSection icon={Info} title={say.details}collapsible className="shrink-0 [&>summary_span]:text-xs [&>summary_span]:tracking-normal [&>summary_span]:normal-case">
            <div className="flex flex-col gap-5 pt-2"><span className="self-start empty:hidden"><MergeChip t={t} now={now} /></span>{!readOnly && <section aria-label={say.owner} className="flex flex-col gap-2">{priority}{note}</section>}{technical}{past}</div>
          </PanelSection>
        </>
      ) : <>{technical}{subtasks}{owner}{past}</>}
    </>
  );
}
