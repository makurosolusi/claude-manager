import { words } from "../../lang/lang.ts";

// Plain words for texts the host writes for its log and its managers. The page shows these and keeps the raw text under Details.
// The host writes and stores them in English, so they are recognised in English whatever language the page is in.

const CUT = /^suspended mid-work by (.+?)(?:; no person rejected it)?$/;
const CUT_SAY = words(
  {
    budget: "Stopped: the spending limit was reached", message: "Stopped to take your new message", restart: "Stopped by a restart of the chat",
    connection: "Stopped: no connection to Claude works right now", app: "Stopped by the app, not by you",
  },
  {
    budget: "Dihentikan: batas biaya tercapai", message: "Dihentikan untuk membaca pesan baru Anda", restart: "Terhenti karena chat dimulai ulang",
    connection: "Dihentikan: saat ini tidak ada koneksi ke Claude yang berfungsi", app: "Dihentikan oleh aplikasi, bukan oleh Anda",
  },
);
/** What cut a turn (`cutRule` in src/host/crash.cut.ts), first match wins. */
const CUT_RULES: readonly [RegExp, keyof ReturnType<typeof CUT_SAY>][] = [
  [/^the budget guard/, "budget"],
  [/^a new message sent with/, "message"],
  [/^a restart of the session/, "restart"],
  [/^the connection failover/, "connection"],
];

/** A turn the host cut, in plain words (`cutError` in src/host/crash.cut.ts); null for any other message. */
export function cutWords(message: string): string | null {
  const by = CUT.exec(message)?.[1];
  return by === undefined ? null : CUT_SAY()[CUT_RULES.find(([re]) => re.test(by))?.[1] ?? "app"];
}

/** An exit as `exitRecord` (src/host/manager.spawn.ts) writes it: how it was classed, then the first line Claude Code printed, if any. */
const EXIT = /^(crash|ok|missing-transcript|stopped|interrupted)(?:: ([\s\S]+))?$/;
const EXIT_SAY = words(
  {
    closed: "Claude Code closed by itself", saved: "Claude Code closed by itself. Your conversation is saved", gone: "Claude Code no longer has this conversation", cut: "It was cut off in the middle of its work",
    /** Sentences of the host's own (crash.resume.ts, manager.lifecycle.ts), as it writes them. */
    hostStopped: "the host stopped while it was working", notTakenOver: "the new host could not take the child over",
  },
  {
    closed: "Claude Code tertutup sendiri", saved: "Claude Code tertutup sendiri. Percakapan Anda tersimpan", gone: "Claude Code tidak lagi punya percakapan ini", cut: "Terputus di tengah pekerjaan",
    hostStopped: "host berhenti saat chat ini sedang bekerja", notTakenOver: "host yang baru tidak bisa mengambil alih chat ini",
  },
);
type ExitKey = keyof ReturnType<typeof EXIT_SAY>;
const EXIT_KINDS: Record<string, ExitKey> = { "missing-transcript": "gone", stopped: "cut", interrupted: "cut" };
const EXIT_SENTENCES: readonly ExitKey[] = ["hostStopped", "notTakenOver"];
/** Why a chat's Claude Code ended, in plain words, with what it printed; any other text of an exit as it is. */
export function crashWords(detail = "crash"): string {
  const t = EXIT_SAY();
  const m = EXIT.exec(detail);
  if (!m) {
    const own = EXIT_SENTENCES.find((k) => EXIT_SAY("en")[k] === detail);
    return own ? t[own] : detail;
  }
  const kind = EXIT_KINDS[m[1]!];
  return m[2] ? `${t[kind ?? "closed"]}: ${m[2]}` : `${t[kind ?? "saved"]}.`;
}

/** Why a task stands still, when the host wrote it for itself (`track` in src/tasks/tasks.sync.ts). */
const TASK_SAY = words(
  {
    // The host writes this for every stop of its own: a silent or looping helper, and one cut off by a restart.
    "stopped by the watchdog": "The app stopped the helper, which hung or was cut off",
    "watchdog escalated": "The helper seems to hang",
    "worker failed": "The helper ended with an error",
  },
  {
    "stopped by the watchdog": "Aplikasi menghentikan pembantu yang macet atau terputus",
    "watchdog escalated": "Pembantu sepertinya macet",
    "worker failed": "Pembantu berhenti karena error",
  },
);
/** That reason in plain words; any other one as it is. */
export function taskWhy(why: string): string {
  const t: Record<string, string> = TASK_SAY();
  return Object.hasOwn(t, why) ? t[why]! : why;
}

/** The host gave up starting itself for a while (src/host/host.ensure.ts). */
export const isStartCap = (cause: string): boolean => /host restart cap reached/.test(cause);
