import { isPermissionName } from "../../browser/browser.permissions.text.ts";
import { CLAUDE_TESTED_FLOOR, CLAUDE_VERSION_TABLE } from "../../claude/claude.versions.ts";
import { jobSentence, type JobNoticeFacts } from "../../commands/job.format.ts";
import { leadTitle } from "../../desktop/desktop.titles.ts";
import type { Warning } from "../../host/health.ts";
import { currentLang, words } from "../../lang/lang.ts";
import type { NeedItem, SayFacts } from "../../needs/needs.types.ts";
import { askSay } from "./browser.ask.words.ts";
import { gateQuestion } from "./browser.hands.ts";
import { fmtInt, fmtTime } from "./format.ts";
import { crashWords, RESTART_SAY } from "./host.words.ts";
import { DESKTOP_NAME } from "../../desktop/desktop.name.ts";

// The host's own texts in the page's language (docs/plans/indonesian-interface.md §4). The host knows no language: it sends its English
// text with a code and plain facts, and the words for each code stand here. An English page shows the text as it was sent; so does any
// page for a code it has no words for, or without the facts they need (an older host). The English side is the host's text to the byte:
// test/host.say.test.ts builds every code the host can send and compares. What others wrote inside the facts stays as it is.

/** The reasons a needs-you browser and a request that looks finished give, when they are the host's own (browser.attention.ts, tasks.finish.ts). */
const REASON = words(
  {
    "a reCAPTCHA check": "a reCAPTCHA check", "an hCaptcha check": "an hCaptcha check", "a Cloudflare check": "a Cloudflare check", "a human check": "a human check", "needs a person": "needs a person",
    "no evidence": "no evidence", unverified: "unverified", "merge not detected": "merge not detected", "a step without a run": "a step without a run",
    "the last report is not a finished one": "the last report is not a finished one", "opened again": "opened again", "no change for 14 days": "no change for 14 days",
    "no change in the main branch yet": "no change in the main branch yet", "no answer in the chat yet": "no answer in the chat yet",
    "a wish without an answer": "a wish without an answer",
  },
  {
    "a reCAPTCHA check": "pemeriksaan reCAPTCHA", "an hCaptcha check": "pemeriksaan hCaptcha", "a Cloudflare check": "pemeriksaan Cloudflare", "a human check": "pemeriksaan bahwa ini manusia", "needs a person": "perlu orang",
    "no evidence": "belum ada bukti hasilnya", unverified: "hasilnya belum diperiksa", "merge not detected": "belum terlihat digabungkan", "a step without a run": "ada langkah yang belum pernah dikerjakan",
    "the last report is not a finished one": "laporan terakhir belum menyatakan selesai", "opened again": "dibuka lagi", "no change for 14 days": "14 hari tanpa perubahan",
    "no change in the main branch yet": "perubahannya belum ada di branch utama", "no answer in the chat yet": "belum ada jawaban di chat",
    "a wish without an answer": "ada keinginan yang belum dijawab",
  },
);
function reason(why = ""): string {
  const t: Record<string, string> = REASON();
  return Object.hasOwn(t, why) ? t[why]! : why;
}

/** A site's question from its facts; nothing when none of the wanted things is known, so the sent line stays. */
function asked(origin: string, wants = ""): { detail?: string } {
  const names = wants.split(",").filter(isPermissionName);
  return names.length ? { detail: askSay(origin, names) } : {};
}

/** The words of the Desktop items: what a question is about to do ("other" for a verb this page does not know), and the macOS permissions. */
const DESKTOP = words<Record<string, string>>(
  { click: "Click", drag: "Drag", scroll: "Scroll", type: "Type into", key: "Press", fill: "Fill in", hover: "Point at", draw: "Draw in", set: "Set", select: "Select text in", pick: "Choose in", choose: "Choose", window: "Close the window", file: "Use a file in", clear: "Clear all notifications", other: "Use", ax: "Accessibility", screen: "Screen Recording" },
  { click: "Klik", drag: "Seret", scroll: "Gulir", type: "Ketik di", key: "Tekan", fill: "Isi", hover: "Arahkan ke", draw: "Gambar di", set: "Atur", select: "Pilih teks di", pick: "Pilih di", choose: "Pilih", window: "Tutup jendela", file: "Pakai file di", clear: "Tutup semua notifikasi", other: "Pakai", ax: "Aksesibilitas", screen: "Perekaman Layar" },
);
/** The verbs that need another word when nothing is named. */
const DESKTOP_BARE = words<Record<string, string>>(
  { type: "Type", fill: "Type", hover: "Point", draw: "Draw", set: "Set a control", select: "Select text", pick: "Choose", window: "Close a window", file: "Use a file" },
  { type: "Ketik", fill: "Ketik", hover: "Arahkan", draw: "Gambar", set: "Atur kontrol", select: "Pilih teks", pick: "Pilih", window: "Tutup jendela", file: "Pakai file" },
);
const desktopVerb = (t: Record<string, string>, verb: string): string => t[Object.hasOwn(t, verb) && verb !== "ax" && verb !== "screen" ? verb : "other"]!;
/** A name that is empty or only repeats the app's is left out, as in askTitle (src/server/desktop.say.ts). */
function desktopAsk(lang: "en" | "id", { verb = "", name, app, leads }: { verb?: string; name: string; app: string; leads?: string }): string {
  const led = leadTitle(leads, name, app, lang);
  if (led) return led;
  const word = desktopVerb(DESKTOP(lang), verb), bare = DESKTOP_BARE(lang), at = lang === "en" ? "in" : "di";
  const own = name.trim().toLowerCase();
  if (own && own !== app.trim().toLowerCase()) return `${word} "${name}" ${at} ${app}?`;
  return `${Object.hasOwn(bare, verb) ? bare[verb] : word} ${at} ${app}?`;
}
/** A permission this page does not know is not named at all. */
const lostGrant = (which: string, line: (name: string) => string, t: Record<string, string>): { detail?: string } =>
  which === "ax" || which === "screen" ? { detail: line(t[which]!) } : {};

/** "Needs you" by code (src/needs/needs.build.ts): the title, the line under it, or both; what is left out is somebody else's text and stays as sent. */
export const NEED_SAY = words(
  {
    "terminal-waits": { title: "Waiting in terminal" },
    "plan-waits": { title: "A plan waits for your yes" },
    "question-waits": { title: "A question waits for your answer" },
    "tool-waits": (f: { tool: string }) => ({ title: `${f.tool} wants your approval` }),
    "policy-change": { title: "Policy change requested" },
    browser: (f: { agent: string | null; why: string }) => ({ title: `${f.agent === null ? "Your browser" : `${f.agent}'s browser`} needs you`, detail: reason(f.why) }),
    "browser-click": (f: { agent: string | null; name: string }) => ({ title: `${f.agent === null ? "Your browser" : `${f.agent}'s browser`} needs you`, detail: gateQuestion(f.name) }),
    "browser-ask": (f: { agent: string | null; origin: string; wants: string }) => ({ title: `${f.agent === null ? "Your browser" : `${f.agent}'s browser`} needs you`, ...asked(f.origin, f.wants) }),
    "desktop-click": (f: { agent: string | null; verb?: string; name: string; app: string; leads?: string }) => ({ title: `${f.agent ?? "An agent"} asks about this Mac`, detail: desktopAsk("en", f) }),
    "desktop-grant": (f: { which: string }) => ({ title: `${DESKTOP_NAME} needs a permission`, ...lostGrant(f.which, (name) => `macOS turned off ${name}.`, DESKTOP("en")) }),
    "question-no-permission": { detail: "Your answer does not allow a push or release by itself." },
    "task-to-check": { detail: "Finished, waits for your check." },
    "chat-stopped": (f: { exit: string | null }) => ({ title: "Stopped by an error", detail: crashWords(f.exit ?? undefined) }),
    "turn-failed": { title: "The last turn failed" },
    "budget-paused": (f: { chats: number }) => ({ title: `Paused by budget${f.chats > 1 ? `: ${f.chats} chats` : ""}` }),
    "no-connection": (f: { chats: number }) => ({ title: `No usable connection${f.chats > 1 ? `: ${f.chats} chats` : ""}` }),
    "friend-asks": (f: { name: string | null }) => ({ title: `${f.name ?? "A linked device"} asks for work` }),
    "tool-share": (f: { id: string }) => ({ title: `Let every project use ${f.id}?` }),
    "job-failed": (f: { job: string }) => ({ title: `Job failed: ${f.job}` }),
    "job-timeout": (f: { job: string }) => ({ title: `Job timed out: ${f.job}` }),
    finished: (f: { why: string }) => ({ detail: reason(f.why) }),
    "finished-many": (f: { count: number }) => ({ title: `${f.count} requests look finished` }),
  },
  {
    "terminal-waits": { title: "Menunggu di terminal" },
    "plan-waits": { title: "Ada rencana yang menunggu persetujuan Anda" },
    "question-waits": { title: "Ada pertanyaan yang menunggu jawaban Anda" },
    "tool-waits": (f) => ({ title: `${f.tool} meminta izin Anda` }),
    "policy-change": { title: "Ada permintaan mengubah aturan izin" },
    browser: (f) => ({ title: f.agent === null ? "Browser Anda menunggu Anda" : `Browser ${f.agent} menunggu Anda`, detail: reason(f.why) }),
    "browser-click": (f) => ({ title: f.agent === null ? "Browser Anda menunggu Anda" : `Browser ${f.agent} menunggu Anda`, detail: gateQuestion(f.name) }),
    "browser-ask": (f) => ({ title: f.agent === null ? "Browser Anda menunggu Anda" : `Browser ${f.agent} menunggu Anda`, ...asked(f.origin, f.wants) }),
    "desktop-click": (f) => ({ title: `${f.agent ?? "Agent"} bertanya soal Mac ini`, detail: desktopAsk("id", f) }),
    "desktop-grant": (f) => ({ title: `${DESKTOP_NAME} perlu izin`, ...lostGrant(f.which, (name) => `macOS mematikan ${name}.`, DESKTOP("id")) }),
    "question-no-permission": { detail: "Jawaban Anda tidak otomatis mengizinkan push atau rilis." },
    "task-to-check": { detail: "Selesai, menunggu pemeriksaan Anda." },
    "chat-stopped": (f) => ({ title: "Berhenti karena error", detail: crashWords(f.exit ?? undefined) }),
    "turn-failed": { title: "Giliran terakhir gagal" },
    "budget-paused": (f) => ({ title: `Dijeda: batas biaya${f.chats > 1 ? ` (${fmtInt(f.chats)} chat)` : ""}` }),
    "no-connection": (f) => ({ title: `Tidak ada koneksi yang bisa dipakai${f.chats > 1 ? ` (${fmtInt(f.chats)} chat)` : ""}` }),
    "friend-asks": (f) => ({ title: `${f.name ?? "Perangkat yang terhubung"} meminta sesuatu dikerjakan` }),
    "tool-share": (f) => ({ title: `Izinkan semua proyek memakai ${f.id}?` }),
    "job-failed": (f) => ({ title: `Pekerjaan terjadwal gagal: ${f.job}` }),
    "job-timeout": (f) => ({ title: `Pekerjaan terjadwal kehabisan waktu: ${f.job}` }),
    finished: (f) => ({ detail: reason(f.why) }),
    "finished-many": (f) => ({ title: `${fmtInt(f.count)} permintaan tampaknya sudah selesai` }),
  },
);

/** What goes wrong with a Claude Code below a version, by the rows of the version table. */
const TOO_OLD = words<Record<string, string>>(
  Object.fromEntries(CLAUDE_VERSION_TABLE.map((r) => [r.below, r.why])),
  {
    "2.1.268": "perintah plugin yang dipakai claude-manager belum ada",
    "2.1.295": "hook pelindung yang gagal dimulai tetap meloloskan perintah",
    [CLAUDE_TESTED_FLOOR]: "mod claude-manager tetap mati di rilis ini",
  },
);
/** The Indonesian reason; for a row only a newer host has, the version it takes. */
const tooOldId = (below: string): string => TOO_OLD("id")[below] ?? `${below}+`;
const lines = (text: string, action: string) => ({ text, action });

interface Shadowed { used: string; usedVersion: string; usedDir: string; newer: string; newerVersion: string; newerDir: string; uninstall: string | null }

/** Warnings by code (src/host/health.ts, health.claude.ts, host.budget.ts and the notices of host.wiring.ts): what happened, and the name of the button that helps. */
export const WARNING_SAY = words(
  {
    "session-missing": lines("The session transcript is missing; a vault copy exists.", "Restore from vault and continue"),
    "session-missing-no-vault": lines("The session transcript is missing and there is no vault copy.", "Start a new manager with the project brain"),
    "transcript-aging": (f: { vault: boolean }) => lines(`Claude Code may delete this transcript soon.${f.vault ? " Saved in vault." : ""}`, "Continue manager"),
    "session-broken": lines("The session cannot be resumed.", "Start a new manager with the project brain"),
    "message-unsent": (f: { said: string; more: number }) => lines(`Not sent, the chat stopped before it read this: “${f.said}”${f.more > 0 ? ` and ${f.more} more` : ""}`, "Send it now"),
    "crash-loop": (f: { times: number }) => lines(`Crashed ${f.times} times in a short time; automatic resume stopped.`, "Resume"),
    "crash-unsafe": lines("It stopped in the middle of a step; check what was done before it goes on.", "Resume and tell it what happened"),
    "crash-resuming": (f: { secs: number; tries: number; max: number }) => lines(`Resuming after crash in ${f.secs} s · ${f.tries}/${f.max}`, "Resume now"),
    crashed: lines("Claude stopped unexpectedly.", "Resume"),
    "startup-failed": (f: { detail: string | null }) => lines(f.detail ? `Startup failed: ${f.detail}` : "Startup failed.", "Retry"),
    "missing-transcript": (f: { vault: boolean }) => (f.vault
      ? lines("Claude Code has no conversation for this session; a vault copy exists.", "Restore from vault and continue")
      : lines("Claude Code has no conversation for this session and there is no vault copy.", "Start a new manager with the project brain")),
    "host-restart": lines(RESTART_SAY("en").cut, "Resume"),
    "bg-session": lines("This session is running in the background in another claude process.", "Copy to a new manager"),
    "brain-failing": (f: { kind?: string }) => lines(f.kind === "limit" ? "Project memory isn't saved yet: the Claude usage limit is reached. It is tried again by itself."
      : f.kind === "signin" ? "Project memory isn't saved yet: Claude needs you to sign in again. It is tried again by itself."
      : "Project memory isn't saved yet. It is tried again by itself.", "Retry"),
    "managed-blocking": (f: { keys: string }) => lines(`Managed settings override: ${f.keys}.`, "Review managed settings"),
    "claude-version-unknown": (f: { why: string }) => lines(`Could not read the Claude Code version: ${f.why}`, "Re-check"),
    "claude-outdated": (f: { version: string; tested: string; broken: boolean; below: string }) => lines(f.broken
      ? `Claude Code ${f.version} is too old: ${TOO_OLD("en")[f.below]}. Update it to keep working.`
      : `Claude Code ${f.version} is older than the tested ${f.tested}: ${TOO_OLD("en")[f.below]}. Work goes on.`, "Update Claude Code"),
    "claude-newest": (f: { version: string; from: string | null }) => lines(`Chats run Claude Code ${f.version}, the newest on this computer; the one on PATH is ${f.from ?? "not starting"}.`, "Undo"),
    "claude-shadowed": (f: Shadowed) => lines(
      `Chats run ${f.used} (${f.usedVersion}), but ${f.newer} is newer (${f.newerVersion}). Put ${f.newerDir} before ${f.usedDir} in PATH, or ${f.uninstall ?? `remove ${f.used}`}, or choose ${f.newer} in Settings › Claude › Claude Code location.`,
      "Open Claude settings"),
    "claude-child-old": (f: { runs: string; installed: string }) => lines(`This chat still runs Claude Code ${f.runs}; ${f.installed} is installed. It restarts on ${f.installed} by itself when idle.`, "Restart this chat"),
    "connection-host-env-ignored": (f: { names: string }) => lines(`The host's environment sets ${f.names}; chats no longer use it. Move it to Connections to keep using it.`, "Move to Connections"),
    "connection-settings-override": (f: { scope: string }) => lines(`A Claude settings file (${f.scope}) sets the connection for this project, so failover cannot work. Move it to Connections.`, "Open Connections"),
    "connection-failed-terminal": (f: { name: string | null; rejected: boolean; next: string }) =>
      lines(`Connection ${f.name ?? "?"} is ${f.rejected ? "rejected" : "exhausted"}; a terminal session does not switch by itself.`, `Restart with ${f.next}`),
    "connection-waiting": (f: { until: string }) => lines(`Every Claude connection is exhausted; this chat resumes at ${f.until}.`, "Resume now"),
    "connection-none-usable": (f: { billing: boolean; name: string | null }) => lines(f.billing
      ? `The balance of ${f.name ?? "the connection"} is empty; this chat waits and goes on by itself when a connection works again.`
      : "Every Claude connection was rejected; this chat waits until you replace a token (it resumes by itself then).", "Open Connections"),
    "connection-stale": (f: { name: string | null }) => lines(`The connection list changed; this session still uses ${f.name ?? "its old connection"}.`, "Restart when idle"),
    "budget-paused": lines("Paused by budget", "Open budget"),
    "state-corrupt": (f: { file: string }) => lines(`State file was corrupt; saved as ${f.file}`, "Dismiss"),
    "orphans-stopped": (f: { count: number }) => lines(`Stopped ${f.count} claude process${f.count === 1 ? "" : "es"} left running by the previous host.`, "Dismiss"),
    "friend-auto-replies": lines("Messages from friends and your other computers now reach your managers. A manager can only answer them; work needs your yes. Stop all messages in Settings › Messages, or mute or block one friend in Inbox › People.", "Dismiss"),
    job: (f: JobNoticeFacts) => lines(jobSentence(f), "Open job"),
  },
  {
    "session-missing": lines("Transkrip sesi ini hilang, tetapi ada backup-nya.", "Pulihkan dari backup dan lanjutkan"),
    "session-missing-no-vault": lines("Transkrip sesi ini hilang dan tidak ada backup-nya.", "Mulai manager baru dengan ingatan proyek"),
    "transcript-aging": (f) => lines(`Claude Code mungkin segera menghapus transkrip ini.${f.vault ? " Backup-nya sudah tersimpan." : ""}`, "Lanjutkan manager"),
    "session-broken": lines("Sesi ini tidak bisa dilanjutkan.", "Mulai manager baru dengan ingatan proyek"),
    "message-unsent": (f) => lines(`Belum terkirim, chat berhenti sebelum membaca ini: “${f.said}”${f.more > 0 ? ` dan ${fmtInt(f.more)} pesan lain` : ""}`, "Kirim sekarang"),
    "crash-loop": (f) => lines(`Berhenti karena error ${fmtInt(f.times)} kali dalam waktu singkat, jadi tidak lagi dilanjutkan otomatis.`, "Lanjutkan"),
    "crash-unsafe": lines("Berhenti di tengah sebuah langkah. Periksa apa yang sudah dikerjakan sebelum dilanjutkan.", "Lanjutkan dan beri tahu apa yang terjadi"),
    "crash-resuming": (f) => lines(`Berhenti karena error, lanjut lagi dalam ${fmtInt(f.secs)} dtk · ${f.tries}/${f.max}`, "Lanjutkan sekarang"),
    crashed: lines("Claude berhenti tiba-tiba.", "Lanjutkan"),
    "startup-failed": (f) => lines(f.detail ? `Gagal dimulai: ${f.detail}` : "Gagal dimulai.", "Coba lagi"),
    "missing-transcript": (f) => (f.vault
      ? lines("Claude Code tidak punya percakapan sesi ini, tetapi ada backup-nya.", "Pulihkan dari backup dan lanjutkan")
      : lines("Claude Code tidak punya percakapan sesi ini dan tidak ada backup-nya.", "Mulai manager baru dengan ingatan proyek")),
    "host-restart": lines(RESTART_SAY("id").cut, "Lanjutkan"),
    "bg-session": lines("Sesi ini sedang berjalan di latar belakang, di proses claude lain.", "Salin ke manager baru"),
    "brain-failing": (f) => lines(f.kind === "limit" ? "Ingatan proyek belum tersimpan: batas pemakaian Claude tercapai. Akan dicoba lagi otomatis."
      : f.kind === "signin" ? "Ingatan proyek belum tersimpan: Anda perlu masuk ke Claude lagi. Akan dicoba lagi otomatis."
      : "Ingatan proyek belum tersimpan. Akan dicoba lagi otomatis.", "Coba lagi"),
    "managed-blocking": (f) => lines(`Ditimpa oleh pengaturan terkelola: ${f.keys}.`, "Lihat pengaturan terkelola"),
    "claude-version-unknown": (f) => lines(`Versi Claude Code tidak bisa dibaca: ${f.why}`, "Periksa lagi"),
    "claude-outdated": (f) => lines(f.broken
      ? `Claude Code ${f.version} terlalu lama: ${tooOldId(f.below)}. Perbarui agar tetap bisa bekerja.`
      : `Claude Code ${f.version} lebih lama dari ${f.tested}, versi terlama yang sudah diuji: ${tooOldId(f.below)}. Pekerjaan tetap berjalan.`, "Perbarui Claude Code"),
    "claude-newest": (f) => lines(`Chat memakai Claude Code ${f.version}, yang terbaru di komputer ini; yang ada di PATH ${f.from ? `versi ${f.from}` : "tidak bisa dijalankan"}.`, "Batalkan"),
    "claude-shadowed": (f) => lines(
      `Chat memakai ${f.used} (${f.usedVersion}), padahal ${f.newer} lebih baru (${f.newerVersion}). Taruh ${f.newerDir} sebelum ${f.usedDir} di PATH, atau ${f.uninstall ? `jalankan ${f.uninstall}` : `hapus ${f.used}`}, atau pilih ${f.newer} di Settings › Claude › Claude Code location.`,
      "Buka Settings Claude"),
    "claude-child-old": (f) => lines(`Chat ini masih memakai Claude Code ${f.runs}, padahal ${f.installed} sudah terpasang. Saat tidak sibuk, chat ini pindah sendiri ke ${f.installed}.`, "Mulai ulang chat ini"),
    "connection-host-env-ignored": (f) => lines(`Lingkungan host mengatur ${f.names}, tetapi chat tidak memakainya lagi. Pindahkan ke Connections agar tetap dipakai.`, "Pindahkan ke Connections"),
    "connection-settings-override": (f) => lines(`Koneksi proyek ini diatur oleh file pengaturan Claude (${f.scope}), jadi tidak bisa berpindah sendiri saat gagal. Pindahkan ke Connections.`, "Buka Connections"),
    "connection-failed-terminal": (f) => lines(`Koneksi ${f.name ?? "?"} ${f.rejected ? "ditolak" : "sudah mencapai batas"}. Sesi terminal tidak berpindah sendiri.`, `Mulai ulang dengan ${f.next}`),
    "connection-waiting": (f) => lines(`Semua koneksi Claude sudah mencapai batas. Chat ini lanjut lagi pada ${fmtTime(f.until)}.`, "Lanjutkan sekarang"),
    "connection-none-usable": (f) => lines(f.billing
      ? `Saldo ${f.name ?? "koneksi ini"} habis. Chat ini menunggu, lalu lanjut sendiri saat ada koneksi yang berfungsi lagi.`
      : "Semua koneksi Claude ditolak. Chat ini menunggu sampai token diganti, lalu lanjut sendiri.", "Buka Connections"),
    "connection-stale": (f) => lines(`List koneksi berubah. Sesi ini masih memakai ${f.name ?? "koneksi lama"}.`, "Mulai ulang saat tidak sibuk"),
    "budget-paused": lines("Dijeda: batas biaya", "Buka Budget"),
    "state-corrupt": (f) => lines(`File status host rusak. Salinannya disimpan sebagai ${f.file}`, "Tutup"),
    "orphans-stopped": (f) => lines(`${fmtInt(f.count)} proses claude yang tertinggal dari host sebelumnya sudah dihentikan.`, "Tutup"),
    "friend-auto-replies": lines("Pesan dari teman dan komputer Anda yang lain sekarang sampai ke manager Anda. Manager hanya bisa membalasnya; pekerjaan perlu persetujuan Anda. Hentikan semua pesan di Settings › Messages, atau senyapkan atau blokir seorang teman di Inbox › People.", "Tutup"),
    job: (f) => lines(jobSentence(f), "Buka tugas"),
  },
);

/** The words of `code` in the page's language; null when the text is to be shown as it was sent. */
function said<T>(table: object, code: string, facts: SayFacts | undefined): T | null {
  const key = code.split(":")[0]!; // a code may name its subject after ":" ("job:j1:created")
  if (currentLang() === "en" || !Object.hasOwn(table, key)) return null;
  const entry = (table as Record<string, unknown>)[key];
  if (typeof entry !== "function") return entry as T;
  return facts ? (entry(facts) as T) : null;
}

/** The title of something that waits, and the line under it, in the page's language. */
export function sayOf(item: Pick<NeedItem, "title" | "detail" | "say">): { title: string; detail?: string } {
  const own = item.say && said<{ title?: string; detail?: string }>(NEED_SAY(), item.say.code, item.say.facts);
  return { title: own?.title ?? item.title, detail: own?.detail ?? item.detail };
}

/** A warning and the name of its button, in the page's language. */
export const sayWarning = (w: Pick<Warning, "code" | "message" | "facts" | "primaryAction">): { text: string; action: string } =>
  said<{ text: string; action: string }>(WARNING_SAY(), w.code, w.facts) ?? { text: w.message, action: w.primaryAction.label };
