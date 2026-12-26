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

/** A restart or a crash in the chat: the strip over the message box and the line in the timeline say the same. */
export const RESTART_SAY = words(
  { cut: "Cut off by a restart in the middle of the work.", stopped: "Cut off by a restart · send a message to continue", again: "Started again after a restart", crash: "Restarted after crash", times: "Restarted" },
  { cut: "Terputus di tengah pekerjaan karena dimulai ulang.", stopped: "Terputus karena dimulai ulang · kirim pesan untuk melanjutkan", again: "Dimulai lagi setelah dimulai ulang", crash: "Dimulai ulang setelah error", times: "Dimulai ulang" },
);
/** A restart line as the host (`sys("host-restart", …)`) or the record (`systemRows`) writes it, in the page's words; any other text as it is. */
export function restartWords(line: string): string {
  const t = RESTART_SAY();
  if (line === "Host restarted" || line === "Host restarted while this manager was working") return t.cut;
  const m = /^(Restarted with the host|Restarted after crash|Restarted)((?: ·)? [\d/×]+| · [\d/×]+)?$/.exec(line);
  if (!m) return line;
  const lead = m[1] === "Restarted with the host" ? t.again : m[1] === "Restarted after crash" ? t.crash : t.times;
  return `${lead}${m[2] ?? ""}`;
}

/** `HOST_RESTART_NOTE` (src/host/crash.recovery.ts) without its "[claude-manager]" mark: the manager gets it in English. */
const NOTE_SAY = words(
  { restart: "The host restarted while you were working; check the last step before redoing anything." },
  { restart: "Dimulai ulang di tengah pekerjaan; langkah terakhir diperiksa dulu sebelum ada yang diulang." },
);
/** A host note as the chat draws it: that sentence in the page's words, the rest of the text as it is. */
export const restartNoteWords = (note: string): string => note.replace(NOTE_SAY("en").restart, () => NOTE_SAY().restart);

/** Why a task stands still,when the host wrote it for itself (`track` in src/tasks/tasks.sync.ts). */
const TASK_SAY = words(
  {
    // The host writes this for every stop of its own: a silent or looping helper, and one cut off by a restart.
    "stopped by the watchdog": "The app stopped the helper, which hung or was cut off",
    "watchdog escalated": "The helper seems to hang",
    "worker failed": "The helper ended with an error",
    interrupted: "The app stopped the helper before it finished",
  },
  {
    interrupted: "Aplikasi menghentikan helper sebelum selesai",
    "stopped by the watchdog": "Aplikasi menghentikan helper yang macet atau terputus",
    "watchdog escalated": "Helper sepertinya macet",
    "worker failed": "Helper berhenti karena error",
  },
);
/** "Not closed: <reason>" (STUCK_WHY in src/tasks/tasks.types.ts, the reasons of GuardFail in src/tasks/tasks.machine.ts). */
const STUCK_SAY = words(
  {
    "Not closed: running": "Not closed yet: a helper is still on it",
    "Not closed: no evidence": "Not closed yet: no proof of the result",
    "Not closed: unverified": "Not closed yet: the result has not been double-checked",
    "Not closed: uncommitted": "Not closed yet: the change is not saved yet",
    "Not closed: merge not detected": "Not closed yet: the change is not in the main version yet",
  },
  {
    "Not closed: running": "Belum ditutup: helper masih mengerjakannya",
    "Not closed: no evidence": "Belum ditutup: belum ada bukti hasilnya",
    "Not closed: unverified": "Belum ditutup: hasilnya belum diperiksa ulang",
    "Not closed: uncommitted": "Belum ditutup: perubahannya belum disimpan",
    "Not closed: merge not detected": "Belum ditutup: perubahannya belum masuk ke versi utama",
  },
);
/** That reason in plain words; any other one as it is. */
export function taskWhy(why: string): string {
  const t: Record<string, string> = { ...TASK_SAY(), ...STUCK_SAY() };
  return Object.hasOwn(t, why) ? t[why]! : why;
}

/** The host gave up starting itself for a while (src/host/host.ensure.ts). */
export const isStartCap = (cause: string): boolean => /host restart cap reached/.test(cause);
