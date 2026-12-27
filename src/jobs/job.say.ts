import { knownFolders } from "../claude/claude.projects.ts";
import { OneshotError } from "../claude/claude.oneshot.ts";
import { CliError } from "../cli.error.ts";
import { openDb } from "../db/db.schema.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { BRIEF_MAX } from "./job.limits.ts";
import { readSentence, type ReadDeps } from "./job.read.ts";
import { missingOf, READY_PROBE, type ReadyProbe } from "./job.ready.ts";
import { createJob, listJobs } from "./job.store.ts";
import type { AskCheck, Job, JobActor } from "./job.types.ts";
import { cleanText, type JobInput } from "./job.validate.ts";

// An ask job made from a sentence: the screen's create, and reading + creating in one step for a chat or a terminal.

/** The same sentence said again within this time answers with the job it already made. */
const SAID_TWICE_MS = 60_000;

/** What is missing is worked out here, never taken from the caller; a `trial` is not saved. */
export async function createAsk(input: JobInput, by: JobActor, probe: ReadyProbe, trial = false, now: Date = new Date()): Promise<Job> {
  input.deliver ??= probe.telegram() ? "telegram" : "app";
  const missing = await missingOf({ deliver: input.deliver, needs: Array.isArray(input.needs) ? input.needs : [], project: input.project }, probe);
  if (trial || missing.length) input.draft = { missing, saved: !trial };
  return createJob(input, by, now);
}

export type Said =
  | { cannot: { what: string; nearest?: string } }
  | { job: Job; checks: AskCheck[]; note?: string; again?: true };

export type SayDeps = Partial<ReadDeps>;

function currentFolders(): string[] {
  const db = openDb();
  try {
    return knownFolders(db);
  } finally {
    db.close();
  }
}

async function saidJustNow(sentence: string, now: Date): Promise<Job | undefined> {
  const { items } = await listJobs({ limit: 200 });
  return items.find((j) => j.type === "ask" && j.brief === sentence && j.draft?.saved !== false && now.getTime() - Date.parse(j.createdAt) < SAID_TWICE_MS);
}

/** Reads the owner's sentence, checks it and saves it (a draft that waits when something is missing). */
export async function jobFromSentence(raw: unknown, by: JobActor, d: SayDeps = {}): Promise<Said> {
  const sentence = cleanText("sentence", raw, BRIEF_MAX);
  const probe = d.probe ?? READY_PROBE;
  const now = d.now ?? new Date();
  const before = await saidJustNow(sentence, now);
  if (before) return { job: before, checks: [], again: true };

  let out: Awaited<ReturnType<typeof readSentence>>;
  try {
    out = await readSentence(sentence, { ...d, folders: d.folders ?? currentFolders(), probe, now });
  } catch (err) {
    if (!(err instanceof OneshotError)) throw err;
    console.error(`jobs: reading a schedule sentence failed ($${err.costUsd.toFixed(4)}): ${redactSecrets(err.cause)}`);
    throw new CliError((await probe.claude())
      ? "Claude could not read this sentence. Try again. Nothing was saved."
      : "Claude is not signed in, so the sentence could not be read. Sign in with `claude auth login`, then say it again. Nothing was saved.", 1, "server");
  }
  const { reading, checks } = out;
  if ("cannot" in reading) return { cannot: reading.cannot };

  // Looked up again: the same sentence may have been saved while this one was being read.
  const meanwhile = await saidJustNow(sentence, now);
  if (meanwhile) return { job: meanwhile, checks: [], again: true };
  const { title, schedule, deliver, needs, project, note } = reading;
  const job = await createAsk({ type: "ask", agent: "", project, brief: sentence, title, schedule, deliver, needs }, by, probe, false, now);
  return { job, checks, ...(note ? { note } : {}) };
}
