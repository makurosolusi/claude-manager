import { useEffect, useRef, useState } from "react";
import { CircleAlert, MonitorSmartphone, Send, TriangleAlert, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { linkify } from "@/lib/chat.links.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { chipsChanged, patchJob, tryCard, type AskCard } from "@/lib/job.ask.ts";
import { fetchJobRuns, jobAction, runSummary } from "@/lib/jobs.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { words } from "../../lang/lang.ts";
import type { JobSchedule } from "../../jobs/job.types.ts";
import type { JobRunRow } from "../../server/jobs.types.ts";

// "Try it now" on the card: one unsaved job per card, run again on each try, and its newest run as the answer.

/** How often the run is read while it is awaited. */
export const TRIAL_POLL_MS = 2_000;
/** This many failed reads in a row and the card says so. */
const READS_FAILED_MAX = 3;
/** A run answered as started that has not shown within this long did not start. */
export const START_WAIT_MS = 60_000;

const SAY = words(
  {
    working: "Working on it…", empty: "It gave no answer", hidden: "The answer is hidden here.", before: "From before your change", answer: "Answer", copy: "Copy result",
    queued: "Sent to your Telegram", off: "Not sent: Telegram is not linked yet", refused: "Not sent: Telegram did not take the message",
    sending: "Waiting to be sent to your Telegram", app: "Not sent: this answer stays in this app",
    took: (span: string) => `Took ${span}`, failed: (why: string) => `It did not work. ${why}`, note: (note: string) => `Not started: ${note}.`,
    unread: "The result can't be read right now.", notStarted: "It did not start.", tryIt: "try this", discard: "discard this",
  },
  {
    working: "Sedang mengerjakan…", empty: "Tidak ada jawaban", hidden: "Jawabannya disembunyikan di sini.", before: "Dari sebelum perubahan Anda", answer: "Jawaban", copy: "Salin hasil",
    queued: "Terkirim ke Telegram Anda", off: "Tidak terkirim: Telegram belum terhubung", refused: "Tidak terkirim: Telegram tidak menerima pesannya",
    sending: "Menunggu dikirim ke Telegram Anda", app: "Tidak dikirim: jawaban ini tetap di aplikasi ini",
    took: (span) => `Selesai dalam ${span}`, failed: (why) => `Belum berhasil. ${why}`, note: (note) => `Belum dimulai: ${note}.`,
    unread: "Hasilnya belum bisa dibaca.", notStarted: "Belum dimulai.", tryIt: "mencoba ini", discard: "membuang ini",
  },
);

export interface Trial {
  id?: string;
  /** The card as the job has it, and as the shown answer was made. */
  inJob: AskCard;
  answered: AskCard;
  /** `asking`: the requests that start a run are out; `waiting`: the run is read; `lost`: it could not be read. */
  phase: "asking" | "waiting" | "lost" | "idle";
  since: number;
  run?: JobRunRow;
  /** The run of the try before: it is not this try's answer. */
  skip?: string;
  note?: string;
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** A finished answer that is still to be sent: it is read on until the run says what happened. */
const unsent = (t: Trial): boolean => t.phase === "idle" && t.answered.deliver === "telegram" && t.run?.status === "ok" && !!t.run.answer && !t.run.sent;
export const isRunning = (t: Trial | null): boolean => t?.phase === "asking" || t?.phase === "waiting";

export function useTrial() {
  const [trial, setTrial] = useState<Trial | null>(null);
  const [problem, setProblem] = useState<{ what: "tryIt" | "discard"; why: string } | null>(null);
  const now = useRef(trial);
  now.current = trial;
  // Bumped when the trial is dropped: an answer to a request of the dropped one changes nothing.
  const generation = useRef(0);
  const busy = useRef(false);
  const put = (next: Trial | null) => { now.current = next; setTrial(next); };

  const remove = async (id: string) => {
    try {
      await jobAction("delete", id);
    } catch (err) {
      console.warn(`discarding tried job ${id} failed, it stays listed as not saved: ${reasonOf(err)}`);
    }
  };

  const start = async (card: AskCard, schedule: JobSchedule) => {
    const old = now.current;
    if (busy.current || isRunning(old)) return;
    setProblem(null);
    // Reading again after it was lost starts no second run.
    if (old?.phase === "lost") return put({ ...old, phase: "waiting", since: Date.now() });
    busy.current = true;
    const mine = generation.current;
    const asking: Trial = { ...(old ?? { inJob: card, answered: card }), phase: "asking", since: Date.now(), note: undefined };
    put(asking);
    let id = old?.id;
    let inJob = asking.inJob;
    try {
      let out;
      if (id) {
        await patchJob(id, inJob, card, schedule);
        inJob = card;
        out = await jobAction("run", id);
      } else {
        out = await tryCard(card, schedule);
        id = out.job.id;
        inJob = card;
      }
      if (mine !== generation.current) return void remove(id);
      const next: Trial = { id, inJob, answered: card, since: asking.since, phase: "waiting", skip: old?.run?.id ?? old?.skip };
      put(out.ran === false ? { ...next, phase: "idle", note: out.note ?? "" } : next);
    } catch (err) {
      if (mine !== generation.current) return;
      put(id ? { ...asking, id, inJob, phase: "idle" } : null);
      setProblem({ what: "tryIt", why: reasonOf(err) });
    } finally {
      busy.current = false;
    }
  };

  /** Forgets the trial and removes its job: a newly read sentence starts clean. */
  const drop = () => {
    generation.current++;
    const id = now.current?.id;
    put(null);
    setProblem(null);
    if (id) void remove(id);
  };

  /** The owner's Discard: true once the job is gone. */
  const discard = async (): Promise<boolean> => {
    const id = now.current?.id;
    if (!id || busy.current) return false;
    busy.current = true;
    setProblem(null);
    try {
      await jobAction("delete", id);
      generation.current++;
      put(null);
      return true;
    } catch (err) {
      setProblem({ what: "discard", why: reasonOf(err) });
      return false;
    } finally {
      busy.current = false;
    }
  };

  /** Save brought the job up to the card. */
  const patched = (card: AskCard) => { if (now.current) put({ ...now.current, inJob: card }); };

  const reading = !!trial?.id && (trial.phase === "waiting" || unsent(trial));
  useEffect(() => {
    if (!reading) return;
    let live = true;
    let failures = 0;
    // The cancel found nothing to take back: the run has started and is waited for.
    let started = false;
    const stop = startVisiblePoll(async () => {
      const t = now.current!;
      try {
        const run = (await fetchJobRuns(t.id!, undefined, 1)).items[0];
        if (!live) return;
        failures = 0;
        const fresh = run && run.id !== now.current!.skip ? run : undefined;
        if (fresh && fresh.status !== "running") put({ ...now.current!, phase: "idle", run: fresh });
        else if (!fresh && !started && now.current!.phase === "waiting" && Date.now() - now.current!.since >= START_WAIT_MS) {
          // Taken back first, so a run said not to have started can never happen later.
          const { cancelled } = await jobAction("cancel", t.id!);
          if (!live) return;
          if (cancelled) put({ ...now.current!, phase: "idle", note: "" });
          else started = true;
        }
      } catch (err) {
        console.warn(`reading the trial run of job ${t.id} failed: ${reasonOf(err)}`);
        if (live && ++failures >= READS_FAILED_MAX) put({ ...now.current!, phase: "lost" });
      }
    }, TRIAL_POLL_MS);
    return () => { live = false; stop(); };
  }, [reading]);

  const failure = problem && { what: SAY()[problem.what], why: problem.why };
  return { trial, failure, start, drop, discard, patched };
}

const SENT: Record<"queued" | "off" | "refused" | "sending" | "app", { icon: LucideIcon; tone: ToneKey }> = {
  queued: { icon: Send, tone: "success" }, off: { icon: TriangleAlert, tone: "warning" }, refused: { icon: CircleAlert, tone: "warning" },
  sending: { icon: Send, tone: "neutral" }, app: { icon: MonitorSmartphone, tone: "neutral" },
};

function Working({ since }: { since: number }) {
  const ms = useNow(SECOND_TICK_MS) - since;
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <ActMark act="think" /><span>{SAY().working}</span><span aria-hidden className="tabular-nums">{fmtSpan(ms)}</span>
    </p>
  );
}

const Problem = ({ children }: { children: string }) => (
  <p role="alert" className="flex items-start gap-1.5 text-sm break-words text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0">{children}</span></p>
);

/** Text only, never markup; http(s) addresses are links, as in the history. */
function Answer({ run }: { run: JobRunRow }) {
  const t = SAY();
  if (!run.text) return <p className="text-sm text-muted-foreground">{run.answer ? t.hidden : t.empty}</p>;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div data-answer role="region" aria-label={t.answer} tabIndex={0} className="focus-ring max-h-[60vh] w-full overflow-y-auto rounded-md border bg-background p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
        {linkify(run.text).map((p, i) => (p.kind === "text" ? p.text : <a key={i} href={p.url} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">{p.label}</a>))}
      </div>
      <CopyButton text={run.text} label={t.copy} withLabel />
    </div>
  );
}

/** Under the card: the count while it runs, then the answer, whether it was sent and how long it took. */
export function TrialResult({ trial, card }: { trial: Trial; card: AskCard }) {
  const t = SAY();
  const { run, answered } = trial;
  if (isRunning(trial)) return <Working since={trial.since} />;
  const sent = answered.deliver === "app" ? "app" : run?.sent ?? (run?.answer ? "sending" : undefined);
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {trial.phase === "lost" && <Problem>{t.unread}</Problem>}
      {trial.note !== undefined && <p role="status" className="text-sm break-words text-tone-warning-fg">{trial.note ? t.note(trial.note) : t.notStarted}</p>}
      {run && (
        <>
          {chipsChanged(answered, card) && <p className="text-sm text-tone-warning-fg">{t.before}</p>}
          {run.status === "ok" ? (
            <>
              <div className="w-full min-w-0"><Answer run={run} /></div>
              {sent && <ToneBadge tone={SENT[sent].tone} icon={SENT[sent].icon} wrap>{t[sent]}</ToneBadge>}
            </>
          ) : <Problem>{t.failed(runSummary({ type: "ask" }, run))}</Problem>}
          {run.endedAt && <p className="text-xs text-muted-foreground tabular-nums">{t.took(fmtSpan(Date.parse(run.endedAt) - Date.parse(run.startedAt)))}</p>}
        </>
      )}
    </div>
  );
}
