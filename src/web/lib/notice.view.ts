import { words } from "../../lang/lang.ts";
import { RID_PREFIX } from "../../verify/verify.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { restartNoteWords, restartWords } from "./host.words.ts";

// A text the app wrote for the manager, read as plain sentences for the owner. The host writes these in English, so they are
// recognised in English whatever language the page is in. A text that matches nothing keeps its own words.

export type NoticeKind = "clash" | "watch" | "reminder" | "connection" | "restarted" | "owner" | "job" | "usage" | "takeover" | "unknown";
export interface NoticeHelper { role: string; /** A task id, or the first characters of an agent id. */ id?: string }
export interface NoticeView {
  kind: NoticeKind;
  title: string;
  line?: string;
  /** The whole text, where it has no short first sentence: drawn under a neutral title. */
  body?: string;
  helpers?: NoticeHelper[];
  files?: string[];
  tasks?: number[];
  forYou: boolean;
  raw: string;
  tone: ToneKey;
  /** The icon, where one kind has several. */
  icon?: "loop" | "moon" | "check" | "message" | "crash";
  /** The original says nothing more than the title. */
  plain?: true;
}

const EN = {
  forManager: "Handled by the manager",
  clashTwo: "Two helpers are changing the same file", clashMany: "Several helpers are changing the same file",
  aHelper: "A helper", theChat: "This chat",
  worked: (who: string, at: number, of: number | null) => (of === null ? `${who} has been working for ${at} ${at === 1 ? "minute" : "minutes"}` : `${who} has worked ${at} of ${of} minutes`),
  longCmd: (who: string, n: string) => `One command has been running for ${n} minutes`,
  hang: (who: string, n: string) => `${who} has shown nothing for ${n} minutes`,
  polling: (who: string) => `${who} keeps checking the same thing over and over`,
  overtime: (who: string) => `${who} is taking longer than expected`,
  noProgress: "No progress for 15 minutes",
  pseudo: (who: string) => `${who} is working hard but not getting further`,
  loop: (who: string) => `${who} is repeating itself`,
  waitDead: (who: string) => `${who} has finished but still shows as running`,
  budget: (who: string) => `${who} has used more than planned`,
  shellLate: "A background command is taking longer than expected", shellVeryLate: "A background command is taking much longer than expected",
  reminder: "A reminder is due", connection: "Switched to another connection", nowOn: (to: string) => `Now using ${to}`,
  restarted: "Restarted while it was working", restartedLine: "The last step is checked before anything is redone", crashed: "Restarted after an error",
  newTask: "You added a task", comment: "You commented on a task", priority: "You changed the priority of a task", moved: "You moved a task",
  later: "You put a task off", keep: "You kept a task for later", goOn: "You asked to continue a task", drop: "You dropped a task",
  reopen: "You said a task is not right yet", accept: "You accepted a result", undo: "You took back a decision on a task", back: "A task you put off is back",
  allowed: "You allowed what was blocked", approved: "You approved a request", denied: "You denied a request",
  sleepOn: "You turned sleep mode on", sleepExtend: "Sleep mode was extended", sleepOff: "You turned sleep mode off", sleepEnded: "Sleep mode ended by itself",
  until: (t: string) => `Until ${t}`, answered: "You answered a question",
  job: "A scheduled job started", usage: "A lot was used in the last hour", usageLine: (usd: string) => `About $${usd}`,
  takeover: "This chat took over from the last one.",
  note: "A note from the app",
};
type Say = typeof EN;

export const NOTICE_SAY = words(EN, {
  forManager: "Ditangani manajer",
  clashTwo: "Dua helper mengubah file yang sama", clashMany: "Beberapa helper mengubah file yang sama",
  aHelper: "Seorang helper", theChat: "Chat ini",
  worked: (who, at, of) => (of === null ? `${who} sudah bekerja ${at} menit` : `${who} sudah bekerja ${at} dari ${of} menit`),
  longCmd: (_who, n) => `Satu perintah sudah berjalan ${n} menit`,
  hang: (who, n) => `${who} tidak menghasilkan apa pun selama ${n} menit`,
  polling: (who) => `${who} terus memeriksa hal yang sama berulang-ulang`,
  overtime: (who) => `${who} bekerja lebih lama dari perkiraan`,
  noProgress: "Tidak ada kemajuan selama 15 menit",
  pseudo: (who) => `${who} sibuk tetapi tidak maju`,
  loop: (who) => `${who} mengulang hal yang sama`,
  waitDead: (who) => `${who} sudah selesai tetapi masih tercatat berjalan`,
  budget: (who) => `${who} memakai lebih banyak dari rencana`,
  shellLate: "Perintah di latar belakang lebih lama dari perkiraan", shellVeryLate: "Perintah di latar belakang jauh lebih lama dari perkiraan",
  reminder: "Ada pengingat", connection: "Pindah ke koneksi lain", nowOn: (to) => `Sekarang memakai ${to}`,
  restarted: "Dimulai ulang di tengah pekerjaan", restartedLine: "Langkah terakhir diperiksa dulu sebelum ada yang diulang", crashed: "Dimulai ulang setelah error",
  newTask: "Anda menambah tugas", comment: "Anda mengomentari tugas", priority: "Anda mengubah prioritas tugas", moved: "Anda memindahkan tugas",
  later: "Anda menunda tugas", keep: "Anda menyimpan tugas untuk nanti", goOn: "Anda meminta tugas dilanjutkan", drop: "Anda membatalkan tugas",
  reopen: "Anda bilang tugas ini belum benar", accept: "Anda menerima hasilnya", undo: "Anda menarik keputusan atas tugas", back: "Tugas yang Anda tunda kembali",
  allowed: "Anda mengizinkan yang tadi diblokir", approved: "Anda menyetujui permintaan", denied: "Anda menolak permintaan",
  sleepOn: "Anda menyalakan mode tidur", sleepExtend: "Mode tidur diperpanjang", sleepOff: "Anda mematikan mode tidur", sleepEnded: "Mode tidur berakhir sendiri",
  until: (t) => `Sampai ${t}`, answered: "Anda menjawab pertanyaan",
  job: "Pekerjaan terjadwal dimulai", usage: "Pemakaian tinggi dalam satu jam terakhir", usageLine: (usd) => `Sekitar $${usd}`,
  takeover: "Chat ini mengambil alih dari chat sebelumnya.",
  note: "Catatan dari aplikasi",
});

type Found = Omit<NoticeView, "raw" | "forYou">;
type Rule = [RegExp, (m: RegExpExecArray, t: Say) => Found | null];

const WATCH_RE = /^\[watch (\S+) (\S+) (\d+)m(?:\/(\d+)m)? · ([\s\S]+?)(?: · suggest: [\s\S]*)?\]$/;
const SHELL_RID = "shell-";
const MANAGER_TYPE = "manager";

/** A watch line (`watchText`); null when its finding is one this page has no sentence for. */
function watch(m: RegExpExecArray, t: Say): Found | null {
  const [, rid, type, at, of, detail] = m as unknown as [string, string, string, string, string | undefined, string];
  const elapsed = Number(at);
  const expected = of === undefined ? null : Number(of);
  // A background command's line: the host writes its type as "worker" (safeType), so its id tells it apart.
  const shell = rid.startsWith(SHELL_RID);
  const who = type === MANAGER_TYPE ? t.theChat : type === "worker" ? t.aHelper : type;
  const base = { kind: "watch" as const, tone: "warning" as ToneKey, ...(type === MANAGER_TYPE || shell ? {} : { helpers: [{ role: type, id: rid.replace(RID_PREFIX, "") }] }) };
  const say = (title: string, extra: Partial<Found> = {}): Found => ({ ...base, title, ...extra });
  let d: RegExpExecArray | null;
  if ((d = /^long-cmd .* (\d+)m$/.exec(detail))) return say(t.worked(who, elapsed, expected), { line: t.longCmd(who, d[1]!), ...(expected !== null && elapsed <= expected ? { tone: "neutral" } : {}) });
  if ((d = /^hang: no output (\d+)m$/.exec(detail))) return say(t.hang(who, d[1]!));
  if (/^polling /.test(detail)) return say(t.polling(who), { icon: "loop" });
  if ((d = /^overtime(, no progress 15m)?$/.exec(detail))) return say(t.overtime(who), { line: d[1] ? t.noProgress : t.worked(who, elapsed, expected) });
  if (/^pseudo-work: /.test(detail)) return say(t.pseudo(who), { icon: "loop" });
  if (/^loop \d+: /.test(detail)) return say(t.loop(who), { icon: "loop" });
  if (/^wait-dead: /.test(detail)) return say(t.waitDead(who));
  if (/^over-budget: /.test(detail)) return say(t.budget(who));
  if (shell && (d = /^(late|very-late): /.exec(detail))) return say(d[1] === "late" ? t.shellLate : t.shellVeryLate);
  return null;
}

const owner = (title: string, icon: NoticeView["icon"], extra: Partial<Found> = {}): Found => ({ kind: "owner", tone: "neutral", title, icon, ...extra });
const taskNo = (n: string) => ({ tasks: [Number(n)] });
const DECISIONS = {
  "put off": "later", "kept for later (no date; do not work on it)": "keep", "told you to continue": "goOn", dropped: "drop",
  "said it is not right yet:": "reopen", "accepted the result of": "accept", "took back the last decision on": "undo",
} as const;

/** Matched against a note without its "[claude-manager] " mark; first match wins. */
const RULES: readonly Rule[] = [
  [WATCH_RE, watch],
  [/^(helper .+?) are (?:both|all) changing (.+) now\. Decide who owns it before you merge their work\.$/, (m, t) => {
    const helpers = [...`${m[1]} and `.matchAll(/helper (.+?) \(([^()\s]+)\) and /g)].map((h) => ({ role: h[1]!, id: h[2]! }));
    return { kind: "clash", tone: "warning", title: helpers.length > 2 ? t.clashMany : t.clashTwo, helpers, files: [m[2]!] };
  }],
  [/^Reminder \S+ is due: ([\s\S]+)$/, (m, t) => ({ kind: "reminder", tone: "info", title: t.reminder, line: m[1]! })],
  [/^Connection .+? was [\s\S]+?; switched to (.+?)\. Check your last step, then continue\.$/, (m, t) => ({ kind: "connection", tone: "info", title: t.connection, line: t.nowOn(m[1]!) })],
  [/^The host restarted while you were working; check the last step before redoing anything\.$/, (_, t) => ({ kind: "restarted", tone: "neutral", title: t.restarted, line: t.restartedLine })],
  [/^You were restarted after a crash at /, (_, t) => ({ kind: "restarted", tone: "warning", icon: "crash", title: t.crashed, line: t.restartedLine })],
  [/^Task T-(\d+) from the owner \(priority [^)]*\): (.*)/, (m, t) => owner(t.newTask, "message", { line: m[2]!, ...taskNo(m[1]!) })],
  [/^Owner comment on task T-(\d+) ".*?": ([\s\S]*)$/, (m, t) => owner(t.comment, "message", { line: m[2]!, ...taskNo(m[1]!) })],
  [/^Owner set task T-(\d+) "[\s\S]*" to priority /, (m, t) => owner(t.priority, "check", taskNo(m[1]!))],
  [/^Owner moved task T-(\d+) "[\s\S]*" from /, (m, t) => owner(t.moved, "check", taskNo(m[1]!))],
  [/^Owner (put off|kept for later \(no date; do not work on it\)|told you to continue|dropped|said it is not right yet:|accepted the result of|took back the last decision on) [^\n]*?T-(\d+)/, (m, t) => owner(t[DECISIONS[m[1] as keyof typeof DECISIONS]], "check", taskNo(m[2]!))],
  [/^The (?:request|task) [^\n]*?T-(\d+)[\s\S]* was put off until now: /, (m, t) => ({ kind: "reminder", tone: "info", title: t.back, ...taskNo(m[1]!) })],
  [/^Owner allowed [\s\S]+ Retry the blocked step\.$/, (_, t) => owner(t.allowed, "check")],
  [/^Owner approved: [\s\S]+ Retry the blocked step\.$/, (_, t) => owner(t.approved, "check")],
  [/^Owner denied [\s\S]+; do not retry, choose another way\.$/, (_, t) => owner(t.denied, "check")],
  [/^The owner turned sleep mode ON until (.+?) \(/, (m, t) => owner(t.sleepOn, "moon", { line: t.until(m[1]!) })],
  [/^The owner's sleep mode was extended until (.+?) \(/, (m, t) => owner(t.sleepExtend, "moon", { line: t.until(m[1]!) })],
  [/^The owner turned sleep mode OFF: /, (_, t) => owner(t.sleepOff, "moon")],
  [/^Sleep mode ended on its own at /, (_, t) => owner(t.sleepEnded, "moon")],
  [/^Owner answered Q-\d+ "[\s\S]* not a permission or an order to push, deploy or release\.$/, (_, t) => owner(t.answered, "message")],
  [/^Job \S+ run \d+\/\d+ \(/, (_, t) => ({ kind: "job", tone: "info", title: t.job })],
  [/^High token use: \$([\d.]+) last hour/, (m, t) => ({ kind: "usage", tone: "warning", title: t.usage, line: t.usageLine(m[1]!) })],
  [/^You are taking over as manager of /, (_, t) => ({ kind: "takeover", tone: "neutral", title: t.takeover })],
];

const MARK_RE = /^\[claude-manager\] /;
/** Where one note ends and the next begins: a blank line before the app's mark, or a new watch line. */
const SPLIT_RE = /\n{2,}(?=\[claude-manager\] )|\n+(?=(?:\[claude-manager\] )?\[watch )/;
const SENTENCE_MAX = 100;
/** Nothing of this goes in a title: a long id, a path, a command. */
const NOT_A_TITLE_RE = /[0-9a-f]{12}|`|\S\/\S+\/|(?:^|\s)\/\S/i;

/** A text no rule knows: its own words, the first sentence as the title when it is a short one. */
function unknown(text: string): Found {
  const shown = restartWords(restartNoteWords(text)).trim();
  const first = /^[^\n]*?[.!?](?=\s|$)|^[^\n]*/.exec(shown)![0];
  const short = first.length <= SENTENCE_MAX && !NOT_A_TITLE_RE.test(first);
  const restart = /^(?:Host r|R)estarted\b/.test(text);
  return {
    kind: restart ? "restarted" : "unknown", tone: restart && /crash/.test(text) ? "warning" : "neutral",
    ...(short ? { title: first, ...(first === shown ? { plain: true } : {}) } : { title: NOTICE_SAY().note, body: shown }),
  };
}

/** The one helper a title starts by naming: it is then drawn inside the title, not named a second time below. */
export const titleHelper = ({ title, helpers }: NoticeView): NoticeHelper | undefined =>
  helpers?.length === 1 && title.startsWith(`${helpers[0]!.role} `) ? helpers[0] : undefined;

function viewOf(raw: string): NoticeView {
  const text = raw.replace(MARK_RE, "");
  for (const [re, make] of RULES) {
    const m = re.exec(text);
    const found = m && make(m, NOTICE_SAY());
    if (found) return { ...found, raw, forYou: false };
  }
  return { ...unknown(text), raw, forYou: false };
}

/** One view per note of a text the app wrote. Pure. */
export const noticeViews = (text: string): NoticeView[] => text.trim().split(SPLIT_RE).map(viewOf);
