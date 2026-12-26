import type { ExitReason } from "../../host/host.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";
import { crashWords } from "./host.words.ts";
import { errorLine, errorPassed } from "./managers.status.ts";

// Why a project's chat stopped, in the words the chat itself uses, and the next step it offers. Pure.

const SAY = words(
  { unknown: "It stopped without saying why", signedOut: "Claude is not signed in", noTranscript: "Transcript missing", signIn: "Sign in", retry: "Try again", resume: "Resume", open: "Open" },
  { unknown: "Berhenti tanpa keterangan", signedOut: "Claude belum masuk", noTranscript: "Transkrip hilang", signIn: "Masuk", retry: "Coba lagi", resume: "Lanjutkan", open: "Buka" },
);

/** `resume`: the button starts the chat again; otherwise it opens the chat, which offers the rest. */
export interface Failure { why: string; label: string; resume: boolean }

const CRASHES: ReadonlySet<ExitReason> = new Set(["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"]);

export function failureOf(row: ManagerRow | undefined): Failure {
  const t = SAY();
  const exit = row?.exit;
  const open = (why: string): Failure => ({ why, label: t.open, resume: false });
  if (exit?.problem === "signed-out") return { why: t.signedOut, label: t.signIn, resume: false };
  if (!exit && row?.lastError && !row.lastError.retrying && !errorPassed(row)) return open(errorLine(row.lastError));
  const crashed = exit && CRASHES.has(exit.reason);
  const why = !crashed ? null : exit.reason === "missing-transcript" ? t.noTranscript : exit.detail ? crashWords(exit.detail) : null;
  if (!why) return open(t.unknown);
  const down = row!.status === "suspended" || row!.status === "exited";
  if (!down) return open(why);
  return { why, label: exit!.reason === "startup-failed" ? t.retry : t.resume, resume: true };
}
