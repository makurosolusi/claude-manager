import type { HistoryOutcome } from "../../browser/browser.history.ts";
import type { LedgerResult, LedgerRow } from "../../browser/browser.ledger.ts";
import { isPermissionName, type PermissionName } from "../../browser/browser.permissions.text.ts";
import { words } from "../../lang/lang.ts";
import type { AuditRow } from "../../server/policy.types.ts";

// Plain words for the Browser page and Activity, in the owner's language: where a session is ("This computer (port 5895)/login",
// "example.com/pay"), what a step did ("Clicked 'Sign in'", "Waited for text 'Login' — timed out after 25 s") and how a session
// ended. Old rows without `to`, `arg` or `timeoutMs` still read, with the generic wording.

/** Longest path shown after the host; a longer one is cut with an ellipsis. */
export const PLACE_PATH_MAX = 24;
const ELLIPSIS = "…";
const DASH = " — ";
const MS_PER_S = 1000;
/** Hosts that are this machine: shown as "This computer". */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "0.0.0.0", "[::1]", "::1"]);

const SAY = words(
  {
    thisComputer: "This computer", on: (place: string) => ` on ${place}`,
    held: "Held: you had control", looped: "Stopped: the same step repeated", refused: (why: string) => (why ? `Refused (${why})` : "Refused"),
    askedFirst: "Asked you first", saidNo: "You said No",
    answeredYes: "You answered Yes", answeredNo: "You answered No", ordered: "You had ordered it",
    noun: { camera: "camera", microphone: "microphone", geolocation: "location", notifications: "notifications", "clipboard-read": "clipboard" },
    and: " and ", siteChanged: "Site permission changed",
    appBlocked: (what: string, site: string) => `Blocked ${what || "a request"}${site ? ` from ${site}` : ""}`,
    youBlocked: (what: string, site: string) => `You blocked ${what || "a request"}${site ? ` from ${site}` : ""}`,
    youAllowed: (what: string, site: string) => `You allowed ${what || "a request"}${site ? ` for ${site}` : ""}`,
    youAllowedOnce: (what: string, site: string) => `You allowed ${what || "a request"} once${site ? ` for ${site}` : ""}`,
    youForgot: (what: string, site: string) => `You cleared the saved answer${what ? ` about ${what}` : ""}${site ? ` for ${site}` : ""}`,
    timedOut: (secs: number) => (secs ? `Timed out after ${secs} s` : "Timed out"), pageClosed: "Page closed", notFound: "Not found",
    failed: (exit: string) => (exit ? `Failed (exit ${exit})` : "Failed"),
    opened: (place: string) => (place ? `Opened ${place}` : "Opened a page"),
    closed: "Closed the browser",
    close: { idle: "Closed after sitting idle", unreachable: "Closed: the browser stopped answering", cap: "Closed to make room for a new one" },
    waited: "Waited", forText: (text: string) => ` for text '${text}'`, forAddress: (url: string) => ` for the address ${url}`,
    forLoad: " for the page to load", seconds: (n: number) => ` ${n} s`, forElement: (what: string) => ` for '${what}'`,
    clicked: (what: string) => (what ? `Clicked '${what}'` : "Clicked"), pressed: (key: string) => (key ? `Pressed ${key}` : "Pressed a key"),
    looked: (what: string) => (what ? `Looked for ${what}` : "Looked for an element"),
    plain: {
      back: "Went back", forward: "Went forward", reload: "Reloaded the page", snapshot: "Read the page", screenshot: "Took a screenshot",
      fill: "Typed into a field", type: "Typed text", scroll: "Scrolled", hover: "Hovered", select: "Picked an option", check: "Ticked a box",
      uncheck: "Cleared a box", eval: "Ran a script", get: "Read page details", record: "Recorded the screen", "needs-you": "Asked you to take over", upload: "Uploaded a file",
      set: "Changed the browser's view settings", keyboard: "Pressed a key",
    },
    other: (verb: string) => (verb ? `${verb.charAt(0).toUpperCase()}${verb.slice(1)}` : "Step"),
    outcome: { done: "Completed", failed: "Failed", stopped: "Stopped", open: "Open now" },
  },
  {
    thisComputer: "Komputer ini", on: (place) => ` di ${place}`,
    held: "Ditahan: Anda sedang memegang kendali", looped: "Dihentikan: langkah yang sama terus berulang", refused: (why) => (why ? `Ditolak (${why})` : "Ditolak"),
    askedFirst: "Ditanyakan dulu ke Anda", saidNo: "Dijawab Tidak oleh Anda",
    answeredYes: "Anda menjawab Ya", answeredNo: "Anda menjawab Tidak", ordered: "Sudah Anda perintahkan",
    noun: { camera: "kamera", microphone: "mikrofon", geolocation: "lokasi", notifications: "notifikasi", "clipboard-read": "clipboard" },
    and: " dan ", siteChanged: "Izin situs diubah",
    appBlocked: (what, site) => `Memblokir ${what || "permintaan"}${site ? ` dari ${site}` : ""}`,
    youBlocked: (what, site) => `Anda memblokir ${what || "permintaan"}${site ? ` dari ${site}` : ""}`,
    youAllowed: (what, site) => `Anda mengizinkan ${what || "permintaan"}${site ? ` untuk ${site}` : ""}`,
    youAllowedOnce: (what, site) => `Anda mengizinkan ${what || "permintaan"} sekali${site ? ` untuk ${site}` : ""}`,
    youForgot: (what, site) => `Anda menghapus jawaban tersimpan${what ? ` soal ${what}` : ""}${site ? ` untuk ${site}` : ""}`,
    timedOut: (secs) => (secs ? `Waktu habis setelah ${secs} dtk` : "Waktu habis"), pageClosed: "Halaman sudah tertutup", notFound: "Tidak ditemukan",
    failed: (exit) => (exit ? `Gagal (exit ${exit})` : "Gagal"),
    opened: (place) => (place ? `Membuka ${place}` : "Membuka halaman"),
    closed: "Menutup browser",
    close: { idle: "Ditutup karena lama tidak dipakai", unreachable: "Ditutup: browser berhenti merespons", cap: "Ditutup untuk memberi tempat bagi yang baru" },
    waited: "Menunggu", forText: (text) => ` teks '${text}'`, forAddress: (url) => ` alamat ${url}`,
    forLoad: " halaman termuat", seconds: (n) => ` ${n} dtk`, forElement: (what) => ` '${what}'`,
    clicked: (what) => (what ? `Mengeklik '${what}'` : "Mengeklik"), pressed: (key) => (key ? `Menekan ${key}` : "Menekan tombol"),
    looked: (what) => (what ? `Mencari ${what}` : "Mencari elemen"),
    plain: {
      back: "Kembali ke halaman sebelumnya", forward: "Maju ke halaman berikutnya", reload: "Memuat ulang halaman", snapshot: "Membaca halaman", screenshot: "Mengambil gambar layar",
      fill: "Mengisi kolom", type: "Mengetik teks", scroll: "Menggulir halaman", hover: "Mengarahkan kursor", select: "Memilih opsi", check: "Mencentang kotak",
      uncheck: "Menghapus centang", eval: "Menjalankan skrip", get: "Membaca detail halaman", record: "Merekam layar", "needs-you": "Meminta Anda mengambil alih", upload: "Meng-upload file",
      set: "Mengatur tampilan browser", keyboard: "Menekan tombol",
    },
    other: (verb) => (verb ? `Langkah "${verb}"` : "Langkah"),
    outcome: { done: "Selesai", failed: "Gagal", stopped: "Dihentikan", open: "Masih terbuka" },
  },
);

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - ELLIPSIS.length)}${ELLIPSIS}` : text);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** A text without the sign-in of any address in it ("https://user:password@site/" reads "https://site/"); a mail address stays. */
function withoutSignIn(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    // Without a scheme, or with a "/", "?" or "#" in the password. "site:8080/@name" is a port and a path, not a sign-in.
    .replace(/[^\s/:@[\]'"(]+:(?!\/\/|\d+(?:[/?#\s]|$))[^\s@]*@(?:[^\s@/?#]*@)*/g, "");
}

/** Splits host+path (or a full URL) into host, port and path; the scheme, sign-in, query and fragment are dropped. */
function partsOf(target: string): { host: string; port: string; path: string } {
  const bare = withoutSignIn(target).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[?#].*$/, "").replace(/^[^/]*@/, "");
  const slash = bare.indexOf("/");
  const hostPort = slash < 0 ? bare : bare.slice(0, slash);
  const path = slash < 0 ? "" : bare.slice(slash).replace(/\/$/, "");
  const m = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(hostPort);
  return { host: (m?.[1] ?? hostPort).toLowerCase(), port: m?.[2] ?? "", path };
}

/** Where a page is, for people: this machine reads "This computer (port 5895)/login", any other place its host plus a short path. Empty for none. */
export function placeLabel(target: string | null | undefined): string {
  if (!target) return "";
  const { host, port, path } = partsOf(target);
  if (!host) return "";
  const short = cut(path, PLACE_PATH_MAX);
  if (LOCAL_HOSTS.has(host) || /^127\./.test(host)) return `${SAY().thisComputer}${port ? ` (port ${port})` : ""}${short}`;
  return `${host}${port ? `:${port}` : ""}${short}`;
}

/** Why a step failed or was refused, in words: "Timed out after 25 s", "Page closed", "Not found", "Failed (exit 2)". */
export function failureText(r: Pick<LedgerRow, "result" | "reason" | "timeoutMs">): string {
  const t = SAY();
  const reason = r.reason ?? "";
  if (r.result === "denied") {
    if (reason === "paused") return t.held;
    if (reason === "loop") return t.looped;
    if (reason === "held") return t.askedFirst;
    if (reason === "owner-no") return t.saidNo;
    return t.refused(withoutSignIn(reason));
  }
  if (reason === "timeout") return t.timedOut(r.timeoutMs ? Math.round(r.timeoutMs / MS_PER_S) : 0);
  if (reason === "page-closed") return t.pageClosed;
  if (reason === "not-found") return t.notFound;
  return t.failed(/^exit-(\d+)$/.exec(reason)?.[1] ?? "");
}

const NAV_VERBS = new Set(["open", "goto", "navigate"]);
/** Rows that record an answer about the agent's browser, his or the app's, not a step the agent took. */
const ANSWER_VERBS = new Set(["gate", "permission"]);
export const isAnswer = (verb: string): boolean => ANSWER_VERBS.has(verb);

/** True when a step went wrong: asking him first ("held"), or an answer to a question, his No included, is not a failure. */
export const isFailure = (r: Pick<LedgerRow, "verb" | "result" | "reason">): boolean => r.result !== "ok" && !isAnswer(r.verb) && r.reason !== "owner-no" && r.reason !== "held";

/** A "permission" note is "<answer>:<name>.<name>", or "block:by-app:<names>" when the app refused by itself. */
function permissionText(note: string, denied: boolean, site: string): string {
  const t = SAY();
  const parts = note.split(":");
  const asked = parts.length > 1 ? parts.at(-1)!.split(".") : [];
  const what = asked.length && asked.every(isPermissionName) ? asked.map((n: PermissionName) => t.noun[n]).join(t.and) : "";
  if (parts[1] === "by-app" || (!note && denied)) return t.appBlocked(what, site);
  const answers: Record<string, (what: string, site: string) => string> = { block: t.youBlocked, allow: t.youAllowed, once: t.youAllowedOnce, forget: t.youForgot };
  return Object.hasOwn(answers, parts[0]!) ? answers[parts[0]!]!(what, site) : t.siteChanged;
}

/** What the kept argument of a wait was for: text, an address, or an element. */
function waitedFor(arg: string): string {
  const t = SAY();
  const text = /^--text\s+(.+)$/.exec(arg);
  if (text) return t.forText(text[1]!);
  const url = /^--url\s+(.+)$/.exec(arg);
  if (url) return t.forAddress(url[1]!);
  if (/^--load\b/.test(arg)) return t.forLoad;
  if (/^\d+$/.test(arg)) return t.seconds(Math.round(Number(arg) / MS_PER_S));
  const what = arg.split(/\s+/).filter((w) => !w.startsWith("-")).join(" ");
  return what ? t.forElement(what) : "";
}

/** What the step did, in a sentence ("Opened example.com", "Clicked 'Sign in'"), without how it ended. */
function actionText(r: Pick<LedgerRow, "verb" | "arg" | "target" | "to" | "reason" | "result">): string {
  const t = SAY();
  const arg = withoutSignIn(r.arg?.trim() ?? "");
  const note = r.reason ?? "";
  if (r.verb === "gate" && note.startsWith("ordered:")) return t.ordered;
  if (r.verb === "gate") return note.startsWith("no:") || (!note.startsWith("yes:") && r.result === "denied") ? t.answeredNo : t.answeredYes;
  if (r.verb === "permission") return permissionText(note, r.result === "denied", placeLabel(r.to || r.target));
  if (NAV_VERBS.has(r.verb)) return t.opened(placeLabel(r.to || r.target));
  if (r.verb === "close") return (t.close as Record<string, string>)[r.reason ?? ""] ?? t.closed;
  if (r.verb === "wait") return `${t.waited}${arg ? waitedFor(arg) : ""}`;
  if (r.verb === "click") return t.clicked(arg.replace(/^--\S+\s+/, ""));
  if (r.verb === "press") return t.pressed(arg);
  if (r.verb === "find") return t.looked(arg);
  return (t.plain as Record<string, string>)[r.verb] ?? t.other(r.verb);
}

const ending = (r: Pick<LedgerRow, "verb" | "result" | "reason" | "timeoutMs">): string => (r.result === "ok" || isAnswer(r.verb) ? "" : `${DASH}${lowerFirst(failureText(r))}`);

/** One history step in plain words; a failed or refused one ends with why ("— timed out after 25 s"). */
export function stepLabel(r: Pick<LedgerRow, "verb" | "result" | "reason" | "arg" | "target" | "to" | "timeoutMs">): string {
  return `${actionText(r)}${ending(r)}`;
}

const RULE_PREFIX = "browser:";
const SESSION_ID_RE = /^b-.+-\d+$/;

/**
 * One audit row of a browser step as a sentence with its place ("Took a screenshot on This computer (port 47973)"), a failed
 * or refused one ending with why. The row's command is "<verb> <profile> <session> [note] [result]" (auditBrowser). Null when
 * the row is not a browser step, or when an allowed row kept no command, so how it ended is unknown.
 */
export function browserStepSentence(row: Pick<AuditRow, "rule" | "decision"> & { detail?: AuditRow["detail"] }): string | null {
  if (!row.rule?.startsWith(RULE_PREFIX)) return null;
  const command = row.detail?.command;
  if (!command && row.decision !== "deny") return null;
  const parts = command?.split(" ") ?? [];
  const last = parts.at(-1);
  const ended = last === "error" || last === "denied" ? last : null;
  if (ended) parts.pop();
  const session = parts.findIndex((p) => SESSION_ID_RE.test(p));
  const reason = session < 0 ? "" : parts.slice(session + 1).join(" ");
  const result = (ended ?? (row.decision === "deny" ? "denied" : "ok")) as LedgerResult;
  const step = { verb: row.rule.slice(RULE_PREFIX.length), target: row.detail?.target ?? "", reason, result };
  const place = placeLabel(step.target);
  const where = place && !NAV_VERBS.has(step.verb) && step.verb !== "permission" ? SAY().on(place) : "";
  return `${actionText(step)}${where}${ending(step)}`;
}

/** How a session ended, as its chip says it. */
export const outcomeLabel = (o: HistoryOutcome): string => SAY().outcome[o];
