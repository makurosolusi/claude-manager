import { useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, RotateCw, SlidersHorizontal } from "lucide-react";
import { AskBox } from "@/components/job.ask.box.tsx";
import { AskCardView, SignIn } from "@/components/job.ask.card.tsx";
import { isRunning, TrialResult, useTrial } from "@/components/job.ask.trial.tsx";
import { projectOptions } from "@/components/job.form.what.tsx";
import type { JobDone } from "@/components/job.form.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { canRead, cardOf, checkCard, isMissing, keepSentence, patchJob, readSentence, runText, saveCard, scheduleFrom, type AskCard } from "@/lib/job.ask.ts";
import { jobAction, jobTitle, type JobView } from "@/lib/jobs.client.ts";
import { words } from "../../lang/lang.ts";
import type { AskMissing } from "../../jobs/job.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const SAY = words(
  {
    again: "Read again", retry: "Try again", details: "Set the details", readIt: "read this sentence", saveIt: "save this",
    offline: "claude-manager can't be reached. Check that it is running, then try again.", signedOut: "Claude is not signed in.", unread: "Claude could not read this sentence.",
    saved: (when: string) => `Saved. Runs ${when}.`, savedOnly: "Saved.",
    waits: (what: string) => `Saved as a draft. It turns on by itself once ${what}.`, and: " and ",
    missing: { claude: "Claude is signed in", telegram: "Telegram is linked", project: "the project is there" } satisfies Record<AskMissing, string>,
  },
  {
    again: "Baca lagi", retry: "Coba lagi", details: "Atur rinci", readIt: "membaca kalimat ini", saveIt: "menyimpan ini",
    offline: "claude-manager tidak bisa dihubungi. Pastikan sedang berjalan, lalu coba lagi.", signedOut: "Claude belum masuk.", unread: "Claude belum bisa membaca kalimat ini.",
    saved: (when) => `Tersimpan. Berjalan ${when}.`, savedOnly: "Tersimpan.",
    waits: (what) => `Tersimpan sebagai draf. Menyala sendiri begitu ${what}.`, and: " dan ",
    missing: { claude: "Claude sudah masuk", telegram: "Telegram terhubung", project: "proyeknya ada" },
  },
);

/** The toast line after Save: when it runs next, or what a draft waits for. */
export function savedText(job: JobView, now = new Date()): string {
  const t = SAY();
  if (job.draft) return t.waits(job.draft.missing.map((m) => t.missing[m]).join(t.and));
  return job.nextDueAt ? t.saved(runText(job.nextDueAt, now)) : t.savedOnly;
}

type Failure = { why: "offline" | "signedOut" | "unread" } | { message: string };
const reasonOf = (err: unknown): string => (err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err));

/** Why a reading failed. The server says the same for every failed model call, so a sign-out is asked for on its own. */
async function failureOf(err: unknown): Promise<Failure> {
  if (!(err instanceof ApiWriteError)) return { why: "offline" };
  try {
    const { checks } = await checkCard({ deliver: "app", needs: [], project: "" });
    if (checks.some((c) => c.need === "claude" && !c.ok)) return { why: "signedOut" };
  } catch (cause) {
    console.warn(`job check after a failed reading (${err.status}) failed: ${reasonOf(cause)}`);
  }
  return err.status === 502 ? { why: "unread" } : { message: err.serverMessage };
}

const Problem = ({ children }: { children: string }) => (
  <p role="alert" className="flex items-start gap-1.5 text-sm break-words text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0">{children}</span></p>
);

interface Props {
  /** The sentence in the box as it opens. */
  initial: string;
  usedProjects: readonly string[];
  onDone: (d: JobDone) => void;
  /** To today's form, with the sentence. */
  onDetails: (text: string) => void;
}

/** "New job" as one sentence: the box, what was understood, Save. */
export function AskView({ initial, usedProjects, onDone, onDetails }: Props) {
  const [text, setText] = useState(initial);
  const [card, setCard] = useState<AskCard | null>(null);
  const [cannot, setCannot] = useState<{ what: string; nearest?: string } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  // Only the newest request of each kind may change what is shown.
  const reads = useRef(0);
  const checks = useRef(0);
  const pendingRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const projectsApi = useApi<ClaudeProject[]>("/api/claude/projects");
  const projects = useMemo(() => projectOptions(projectsApi.data ?? [], usedProjects), [projectsApi.data, usedProjects]);
  const t = SAY();
  const { trial, failure: trialFailure, start, drop, discard, patched } = useTrial();
  const running = isRunning(trial);

  useEffect(() => keepSentence(text), [text]);

  const read = async (raw: string) => {
    const sentence = raw.trim();
    if (!canRead(sentence) || pendingRef.current === sentence) return;
    const mine = ++reads.current;
    pendingRef.current = sentence;
    setPending(sentence);
    setFailure(null);
    setCannot(null);
    setSaveFailure(null);
    try {
      const { reading, checks: found } = await readSentence(sentence);
      if (mine !== reads.current) return;
      checks.current++; // a check still running belongs to the old card
      drop(); // and so does the job that was tried
      if ("cannot" in reading) {
        setCard(null);
        setCannot(reading.cannot);
      } else setCard(cardOf(sentence, reading, found));
    } catch (err) {
      console.warn(`reading a job sentence failed: ${reasonOf(err)}`);
      const why = await failureOf(err);
      if (mine === reads.current) setFailure(why);
    } finally {
      if (mine === reads.current) {
        pendingRef.current = null;
        setPending(null);
      }
    }
  };

  const recheck = async (of: AskCard) => {
    const mine = ++checks.current;
    try {
      const out = await checkCard(of);
      if (mine === checks.current) setCard((c) => c && { ...c, checks: out.checks });
    } catch (err) {
      console.warn(`job check failed, the old checks stay: ${reasonOf(err)}`);
    }
  };

  const change = (next: AskCard) => {
    const asks = !!card && (next.deliver !== card.deliver || next.project !== card.project || next.needs.join() !== card.needs.join());
    setCard(next);
    if (asks) void recheck(next);
  };

  // Something is missing: coming back to the window (from linking Telegram, say) looks again.
  const cardRef = useRef(card);
  cardRef.current = card;
  const missing = !!card && isMissing(card.checks);
  useEffect(() => {
    if (!missing) return;
    const onFocus = () => { if (cardRef.current) void recheck(cardRef.current); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [missing]); // eslint-disable-line react-hooks/exhaustive-deps -- recheck uses only refs and setters

  const stale = !!card && text.trim() !== card.of;

  const save = async () => {
    if (!card || stale || running || savingRef.current) return;
    const out = scheduleFrom(card.when, card.tz);
    if ("error" in out) return;
    savingRef.current = true;
    setSaving(true);
    setSaveFailure(null);
    try {
      let job: JobView;
      if (trial?.id) {
        // The tried job is the one that is saved: no second job.
        await patchJob(trial.id, trial.inJob, card, out.schedule);
        patched(card);
        job = (await jobAction("save", trial.id)).job;
      } else job = await saveCard(card, out.schedule);
      keepSentence("");
      onDone({ job, how: "created", said: savedText(job), name: job.title ?? jobTitle(job) });
    } catch (err) {
      setSaveFailure(COULDNT()(SAY().saveIt, reasonOf(err)));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const tryIt = () => {
    if (!card || stale || savingRef.current) return;
    const out = scheduleFrom(card.when, card.tz);
    if ("error" in out) return;
    setSaveFailure(null);
    void start(card, out.schedule);
  };

  const discardTried = async () => {
    if (!(await discard())) return;
    checks.current++;
    setCard(null);
    setSaveFailure(null);
  };

  const details = (
    <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" onClick={() => onDetails(text)}><SlidersHorizontal aria-hidden />{t.details}</Button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
      <fieldset disabled={running} className="contents">
        <AskBox text={text} reading={pending !== null} onText={setText} onRead={(x) => void read(x)} />
      </fieldset>
      {failure && (
        <div className="flex flex-col gap-2">
          <Problem>{"message" in failure ? COULDNT()(t.readIt, failure.message) : t[failure.why]}</Problem>
          <div className="flex flex-wrap gap-2">
            {"why" in failure && failure.why === "signedOut" && <SignIn onDone={() => void read(text)} />}
            <Button type="button" size="sm" className="max-sm:min-h-11" disabled={!canRead(text) || pending !== null} onClick={() => void read(text)}><RotateCw aria-hidden />{t.retry}</Button>
            {details}
          </div>
        </div>
      )}
      {cannot && (
        <div role="status" className="flex flex-col items-start gap-2 rounded-lg bg-muted/40 p-4 text-sm">
          <p className="break-words">{cannot.what}</p>
          {cannot.nearest && (
            <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal max-sm:min-h-11"
              onClick={() => { setText(cannot.nearest!); void read(cannot.nearest!); }}>{cannot.nearest}</Button>
          )}
        </div>
      )}
      {stale && pending !== text.trim() && !failure && (
        <Button type="button" variant="outline" size="sm" className="self-start max-sm:min-h-11" disabled={!canRead(text)} onClick={() => void read(text)}><RotateCw aria-hidden />{t.again}</Button>
      )}
      {card && (
        <AskCardView card={card} projects={projects} stale={stale} saving={saving} running={running} tried={!!trial?.id} onChange={change} onSignedIn={() => void recheck(card)} onSave={() => void save()}
          onTry={tryIt} onDiscard={trial?.id ? () => void discardTried() : undefined}
          result={(trial || trialFailure) && (
            <>
              {trial && <TrialResult trial={trial} card={card} />}
              {trialFailure && <Problem>{COULDNT()(trialFailure.what, trialFailure.why)}</Problem>}
            </>
          )} />
      )}
      {card && saveFailure && <Problem>{saveFailure}</Problem>}
    </div>
  );
}
