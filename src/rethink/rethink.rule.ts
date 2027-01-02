import { filesNamed, jaccard, SAME_TASK_JACCARD } from "../verify/verify.escalate.ts";
import type { Facts, Launch, Round, Stuck, Words } from "./rethink.types.ts";

// When a request goes round in circles (docs/plans/rethink-t2256.md, "The rule"). Pure: facts and clock come in as arguments.

/** Failures and repairs older than this do not count. */
export const STUCK_WINDOW_MS = 72 * 3600_000;
export const COMPLAINTS_MIN = 2;
export const FAILURES_MIN = 2;
export const REPAIRS_MIN = 3;
/** After this many ended rounds on the request, one complaint is enough. */
export const LONG_ROUNDS = 3;
/** Roles that are held on a stuck request; every other one may look, think and check. */
const HELD_ROLES = ["coder"];
export const isHeldRole = (role: string): boolean => HELD_ROLES.includes(role);
const NOT = "(?:tidak|tak|gak|ga|nggak|enggak|ngga|kagak)";
/** Said with "not" or "gone", so nothing is wrong: "tidak ada bug", "error nya sudah hilang", "no errors". */
const CLEARED = new RegExp([
  String.raw`\b(?:${NOT}|no|without|tanpa|bukan)(?:\s+(?:ada|lagi|any|more))*\s+(?:bugs?|errors?|masalah|problems?|issues?|kendala|gagal|salah|rusak)\b`,
  String.raw`\b(?:bugs?|errors?|masalah|kendala|problems?|issues?)\s*-?(?:nya)?\s+(?:sudah|udah|telah|is|are|was|has been|have been)\s+(?:${NOT}\s+ada|hilang|beres|selesai|teratasi|gone|fixed|solved)\b`,
].join("|"), "gi");
/** What may happen, not what did: "kalau masih error, kabari", "if it still fails". */
const SUPPOSED = /\b(?:jika|kalau|kalo|bila|apabila|if|in case)\s+(?:\S+\s+)?(?:masih|belum|error|gagal|ada|still|it|there)\b[^,.;!?\n]*/gi;
/** A clause that opens a sentence with a wish verb names what he wants: "tampilkan pesan error saat upload". One that says "still" is no wish. */
const WISH = /(^|[.!?;\n]\s*)(?:please\s+add|tambahkan|tambah|buatkan|buat|tampilkan|add|show|create)\b(?![^,.!?;\n]*\b(?:masih|tetap|still)\b)[^,.!?;\n]*/gi;
/** A phrase that says something does not work or is unchanged; "still", "not yet", "why" or "error" alone say neither. */
const COMPLAINT = new RegExp(String.raw`\b(?:${[
  String.raw`(?:masih|tetap|still)\s+(?:(?:saja|aja|juga)\s+)?(?:errors?|gagal|salah(?!\s+satu)|sama|rusak|${NOT}|not|belum|begitu|wrong|broken|failing|the same|ada\s+(?:bug|error|masalah|kesalahan)|bug|muncul|berputar\w*|membingungkan|rumit|ribet|lambat|lemot|buggy|slow|confusing)`,
  String.raw`(?:beberapa|berkali(?:[-\s]?kali)?|sering|selalu)\s+(?:kali\s+)?error`,
  String.raw`error\s+berkali[-\s]?kali`,
  String.raw`(?:belum|${NOT})\s+(?:juga\s+)?(?:bisa|muncul|jalan|berfungsi|berubah|sesuai|tampil|terlihat|kelihatan|beres|selesai|benar|lancar|nyaman|rapi|jelas|cerdas)`,
  String.raw`error\s+(?:lagi|terus|saat|ketika)`,
  String.raw`(?:muncul|ada|kena|(?:men)?dapat(?:kan|i)?)\s+error`,
  String.raw`gagal|salah(?!\s+satu)|rusak|(?:me)?nambal|tambal|merepotkan\w*|broken|not working|(?:doesn.?t|does not|didn.?t)\s+work|keeps? (?:failing|crashing)`,
  // "tidak terlalu rumit" and "jangan dibuat rumit" say what he wants, not what went wrong.
  String.raw`(?<!\b(?:${NOT}|jangan|not|don.?t)\s+)(?:(?:membuat(?:nya)?|kamu\s+buat|terlalu|jadi|dibuat)\s+rumit|making it complicated|too complicated)`,
  String.raw`(?:tidak\s+menyelesaikan\s+(?:akar\s+)?masalah(?:nya)?|tanpa\s+menyelesaikan)`,
].join("|")})\b`, "i");

/** Not after "not": "kamu tidak menambal lagi" is no reproach. */
const UNNEGATED = String.raw`(?<!\b(?:${NOT}|bukan|not)\s+(?:(?:terus|menerus|lagi)[-\s]+){0,3})`;
/** He names the loop himself ("kamu hanya menambal", "terus menambal", "nambal lagi"): said once, it is enough. */
const PATCHING = new RegExp([
  String.raw`\b(?:kamu|you)\s+(?:(?:hanya|cuma|terus|selalu|mulai|masih|malah|juga|sudah|kembali|are|keep|just|only|still)\s+){1,5}(?:(?:me)?(?:nambal|tambal)|patching)\b`,
  String.raw`\b${UNNEGATED}terus(?:[-\s]+menerus)?\s+(?:me)?nambal\b`,
  String.raw`\b${UNNEGATED}(?:(?:me)?nambal\s+(?:lagi|terus)|patching\s+again)\b`,
].join("|"), "i");

/** What says something about the work as it is: the cleared, the supposed and the wished are taken out. */
const asIs = (text: string): string => text.replace(CLEARED, " ").replace(SUPPOSED, " ").replace(WISH, "$1 ");

/** He says it is still wrong, guessed from the words. */
export const isComplaint = (text: string): boolean => COMPLAINT.test(asIs(text));
const namesLoop = (text: string): boolean => PATCHING.test(asIs(text));

/** The button "Not right yet" says it whatever words came with it, and so do his words; the manager can only add a yes, never take one away. */
const saysWrong = (w: Words): boolean => !!w.pressed || w.stillWrong === true || namesLoop(w.text) || isComplaint(w.text);

/** Words of a repair."never", "no longer" and "still" are not among them: goals of new features are full of them. */
const REPAIR = /\b(?:fix|fixes|fixed|repairs?|broken|bugs?|wrong|fails|failing|regress\w*|crash\w*|flaky|cure|(?:memper|per)baiki|betulkan|rusak|gagal|salah|tidak (?:bisa|muncul|jalan|berfungsi))\b/i;
const GOAL = /^[\s>*-]*(?:\*\*)?goal(?:\*\*)?\s*:\s*([^\n]*)/im;
const GOAL_FALLBACK_CHARS = 200;

/** The brief's "Goal:" line, else its first words. */
export const goalOf = (brief: string): string => (GOAL.exec(brief)?.[1] ?? brief.slice(0, GOAL_FALLBACK_CHARS)).replace(/^[\s*]+/, "").trim();

export const isRepair = (goal: string): boolean => REPAIR.test(goal);

const NOT_SOURCE = /(?:^|\/)(?:tests?|__tests__|docs|changes)\/|\.(?:test|spec)\.\w+$|\.md$/i;
/** A label at the start of a line ("Own:", "Don't touch:") up to the next one. */
const SECTION = /^[\s>*-]*(?:\*\*)?([A-Za-z][A-Za-z' ’]{1,24}?)(?:\*\*)?\s*:/;

/** The part of a brief that says what will be changed: its "Own:" lines, else all but what it must leave alone or only read. */
function changedPart(brief: string): string {
  const parts: { label: string; text: string }[] = [{ label: "", text: "" }];
  for (const line of brief.split("\n")) {
    const label = SECTION.exec(line)?.[1]?.toLowerCase();
    if (label) parts.push({ label, text: line });
    else parts.at(-1)!.text += `\n${line}`;
  }
  const own = parts.filter((p) => /^(?:own|owns|files you own|your files)$/.test(p.label));
  return (own.length ? own : parts.filter((p) => !/touch|^context$|^read\b/.test(p.label))).map((p) => p.text).join("\n");
}

/** Whether the brief is about to change this source file; tests, docs and names like index.ts never count. */
const changes = (part: string, file: string): boolean => !NOT_SOURCE.test(file) && filesNamed([file], part) > 0;

/** Each "still wrong" of his that came after work had ended since the one before. After a note, only work that ended after it counts. */
function complaints(facts: Facts, now: number): Words[] {
  const ends = facts.rounds.filter((r) => r.onRequest).flatMap((r) => r.ends);
  const out: Words[] = [];
  let since = 0;
  for (const w of facts.words) {
    if (w.at > now) break;
    if (since < facts.openedAt && w.at > facts.openedAt) since = facts.openedAt;
    if (!ends.some((e) => e > since && e < w.at) || !saysWrong(w)) continue;
    out.push(w);
    since = w.at;
  }
  return out;
}

const newest = (at: readonly number[]): number => at.reduce((a, b) => Math.max(a, b), 0);
const failure = (r: Round) => ({ at: r.failedAt!, role: r.role, goal: r.goal });

/** Why the launch would be one more patch of the same thing, or null when it may go. */
export function stuckOn(facts: Facts, launch: Launch, now: number): Stuck | null {
  if (!facts.request || !isHeldRole(launch.role)) return null;
  const from = Math.max(facts.openedAt, now - STUCK_WINDOW_MS);
  const part = changedPart(launch.brief);
  const said = complaints(facts, now);
  const fresh = said.filter((w) => w.at > facts.openedAt);
  const afterLongWork = (w: Words) => facts.rounds.filter((r) => r.onRequest && r.ends.some((e) => e > from && e < w.at)).length >= LONG_ROUNDS;
  const words = said.length >= COMPLAINTS_MIN || fresh.some((w) => namesLoop(w.text) || afterLongWork(w)) ? fresh : [];
  const failed = facts.rounds.filter((r) => r.failedAt !== null && r.failedAt > from && r.failedAt <= now
    && (jaccard(r.brief, launch.brief) >= SAME_TASK_JACCARD || (r.onRequest && r.files.some((f) => changes(part, f)))));
  const repairs = isRepair(goalOf(launch.brief)) ? facts.rounds.filter((r) => r.onRequest && r.endedAt !== null && r.endedAt > from && r.endedAt <= now && isRepair(r.goal)) : [];
  const files = [...new Set(repairs.flatMap((r) => r.files))].filter((f) => changes(part, f))
    .map((path) => ({ path, ends: repairs.filter((r) => r.files.includes(path)).map((r) => r.endedAt!) })).sort((a, b) => b.ends.length - a.ends.length);
  const file = files[0] && files[0].ends.length >= REPAIRS_MIN ? files[0] : null;
  const rounds = failed.length >= FAILURES_MIN ? failed : [];
  if (!words.length && !rounds.length && !file) return null;
  return {
    why: [...(words.length ? ["owner" as const] : []), ...(rounds.length ? ["failed" as const] : []), ...(file ? ["repaired" as const] : [])],
    words, failed: rounds.map(failure), ...(file ? { file: { path: file.path, times: file.ends.length } } : {}),
    newestAt: newest([...words.map((w) => w.at), ...rounds.map((r) => r.failedAt!), ...(file?.ends ?? [])]),
  };
}

/** The rounds that did not cure it: they failed, or he said after them that it is still wrong. Without any, every round that ended. */
export function triedBefore(facts: Facts): Round[] {
  const ended = facts.rounds.filter((r) => r.onRequest && r.endedAt !== null);
  const last = newest(complaints({ ...facts, openedAt: 0 }, Infinity).map((w) => w.at));
  const not = ended.filter((r) => r.failedAt !== null || r.ends.some((e) => e < last));
  return not.length ? not : ended;
}

/** The first "still wrong" after a round, when no later round ended before it. */
export function complaintAfter(facts: Facts, r: Round): Words | null {
  if (r.endedAt === null) return null;
  const w = facts.words.find((x) => x.at > r.endedAt! && saysWrong(x));
  return w && !facts.rounds.some((o) => o.onRequest && o.endedAt !== null && o.endedAt > r.endedAt! && o.endedAt < w.at) ? w : null;
}
