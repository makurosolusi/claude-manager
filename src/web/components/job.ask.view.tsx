import { useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, RotateCw, SlidersHorizontal } from "lucide-react";
import { AskBox } from "@/components/job.ask.box.tsx";
import { AskCardView } from "@/components/job.ask.card.tsx";
import { isRunning, TrialResult, useTrial } from "@/components/job.ask.trial.tsx";
import { projectOptions, type ScheduleProject } from "@/components/job.form.what.tsx";
import type { JobDone } from "@/components/job.form.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SignInSheet } from "@/components/workspace.signin.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useAuth } from "@/lib/claude.auth.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { canRead, cardOf, checkCard, isMissing, keepSentence, patchJob, readSentence, saveCard, scheduleFrom, withProject, type AskCard } from "@/lib/job.ask.ts";
import { savedText } from "@/lib/job.when.words.ts";
import { jobAction, jobTitle, type JobView } from "@/lib/jobs.client.ts";
import { words } from "../../lang/lang.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const SAY = words(
  {
    again: "Read again", retry: "Try again", signIn: "Sign in", details: "Set the details", readIt: "read this sentence", saveIt: "save this",
    offline: "claude-manager can't be reached. Check that it is running, then try again.", signedOut: "Claude is not signed in.", unread: "Claude could not read this sentence.",
  },
  {
    again: "Baca lagi", retry: "Coba lagi", signIn: "Masuk", details: "Atur rinci", readIt: "membaca kalimat ini", saveIt: "menyimpan ini",
    offline: "Aplikasi tidak bisa dihubungi. Pastikan claude-manager sedang berjalan, lalu coba lagi.", signedOut: "Claude belum masuk.", unread: "Claude belum bisa membaca kalimat ini.",
  },
);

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

/** Signing in is the way out of a failed reading, so here it is the filled button (the card's `SignIn` is outlined). */
function SignInFirst({ onDone }: { onDone: () => void }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" className="max-sm:min-h-11" onClick={() => setOpen(true)}>{SAY().signIn}</Button>
      <SignInSheet open={open} auth={auth} onClose={() => setOpen(false)} onDone={onDone} />
    </>
  );
}

interface Props {
  /** The sentence in the box as it opens. */
  initial: string;
  /** A card already filled (`id`: the saved job it changes), shown with no reading. */
  filled?: { card: AskCard; id?: string };
  /** Read the sentence as it opens. */
  readNow?: boolean;
  usedProjects: readonly string[];
  onDone: (d: JobDone) => void;
  onClose: () => void;
  /** To today's form, with the sentence; absent while a saved job is changed. */
  onDetails?: (text: string) => void;
}

/** A job as one sentence: the box, what was understood, Save. */
export function AskView({ initial, filled, readNow, usedProjects, onDone, onClose, onDetails }: Props) {
  // Fixed for this opening: a refetched job (the detail page polls) must not move what his changes are compared with.
  const [from] = useState(filled);
  const changing = from?.id;
  const [text, setText] = useState(from?.card.of ?? initial);
  const [card, setCard] = useState<AskCard | null>(from?.card ?? null);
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

  // The tab's kept sentence belongs to a new job typed by him, never to a filled card.
  useEffect(() => { if (!from) keepSentence(text); }, [from, text]);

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

  useEffect(() => {
    if (from) void recheck(from.card);
    else if (readNow) void read(initial);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when it opens

  const change = (next: AskCard) => {
    const asks = !!card && (next.deliver !== card.deliver || next.project !== card.project || next.needs.join() !== card.needs.join());
    setCard(next);
    if (asks) void recheck(next);
  };

  // A habit kept from a chat with Central carries Central's folder, which is no project.
  const central = (projectsApi.data as ScheduleProject[] | null)?.find((p) => p.central)?.cwd;
  useEffect(() => { if (card && central && card.project === central) change(withProject(card, "")); }, [card?.project, central]); // eslint-disable-line react-hooks/exhaustive-deps -- only when either changes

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
  const signedOut = !!failure && "why" in failure && failure.why === "signedOut";

  const save = async () => {
    if (!card || stale || running || savingRef.current) return;
    const out = scheduleFrom(card.when, card.tz);
    if ("error" in out) return;
    savingRef.current = true;
    setSaving(true);
    setSaveFailure(null);
    try {
      if (changing) {
        const changed = await patchJob(changing, from.card, card, out.schedule);
        if (!changed) return onClose();
        return onDone({ job: changed, how: "edited", said: savedText(changed), name: changed.title ?? jobTitle(changed) });
      }
      let job: JobView;
      if (trial?.id) {
        // The tried job is the one that is saved: no second job.
        await patchJob(trial.id, trial.inJob, card, out.schedule);
        patched(card);
        job = (await jobAction("save", trial.id)).job;
      } else job = await saveCard(card, out.schedule);
      if (!from) keepSentence("");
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

  const details = onDetails && (
    <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" onClick={() => onDetails(text)}><SlidersHorizontal aria-hidden />{t.details}</Button>
  );

  return (
    // With a card, the bottom space is the last child's margin: padding would let text show under the card's stuck buttons.
    <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4 sm:px-6 ${card ? "[&>:last-child]:mb-[max(1rem,env(safe-area-inset-bottom))]" : "pb-[max(1rem,env(safe-area-inset-bottom))]"}`}>
      <fieldset disabled={running} className="contents">
        <AskBox text={text} reading={pending !== null} onText={setText} onRead={(x) => void read(x)} />
      </fieldset>
      {failure && (
        <div className="flex flex-col gap-2">
          <Problem>{"message" in failure ? COULDNT()(t.readIt, failure.message) : t[failure.why]}</Problem>
          <div className="flex flex-wrap gap-2">
            {signedOut && <SignInFirst onDone={() => void read(text)} />}
            <Button type="button" size="sm" variant={signedOut ? "outline" : "default"} className="max-sm:min-h-11" disabled={!canRead(text) || pending !== null} onClick={() => void read(text)}><RotateCw aria-hidden />{t.retry}</Button>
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
          changing={!!changing} onTry={tryIt} onDiscard={trial?.id ? () => void discardTried() : undefined}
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
