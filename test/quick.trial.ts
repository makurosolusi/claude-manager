// The quick prompt's follow-ups in the program he works in, against the real model (T-2674). Run by hand, never by
// `bun test`: `bun test/quick.trial.ts <path to claude> <model>`. Nothing moves on the Mac: the screens are saved ones and the
// answers are only read. At most CALLS_MAX model calls a run; it ends with the counts per case, every wrong answer whole, and
// the time to the first whole line.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHILD_SYSTEM } from "../src/server/quick.api.ts";
import { createQuickSession, type QuickSession } from "../src/server/quick.session.ts";
import { againPrompt, quickPrompt, quickReader, type QuickFacts, type QuickMore, type QuickPart, type QuickScreen } from "../src/voice/quick.words.ts";

const [bin, model] = process.argv.slice(2);
if (!bin || !model) throw new Error("run as: bun test/quick.trial.ts <path to claude> <model>");

const ROUNDS = 5;
const CALLS_MAX = 155;
/** The child needs this long before its first question is answered at its usual speed. */
const WARM_MS = 1_500;
const MAC = "iMac";

const FACTS: QuickFacts = { busy: null, sinceMs: null, unanswered: [], lastReply: "Laporan penjualan sudah selesai.", tasks: ["Laporan penjualan"], name: "Kambing" };
const ASKED: QuickFacts = { ...FACTS, lastReply: "Mau saya mulai sekarang?" };

const digits = Array.from({ length: 10 }, (_, i) => `button "${i}"`).join("\n");
const calculator = (shown: string): QuickScreen => ({
  mac: MAC,
  text: `Calculator, window "Calculator"\ntext "${shown}"\n${digits}\nbutton "Add"\nbutton "Multiply"\nbutton "Equals"\nbutton "All Clear"`,
});
const FINDER: QuickScreen = { mac: MAC, text: `Finder, window "Documents"\nbutton "Back"\nfield "Search"\nrow "Downloads"` };
const notesShowing = (note: string): QuickScreen => ({ mac: MAC, text: `Notes, window "Notes"\nbutton "New Note"\nfield "Search"\nrow "New Note"\ntext area "Note" "${note}"` });
const NOTES = notesShowing("");
/** A made-up program: what he calls Memory stands there as a tab "Mem". */
const METER: QuickScreen = { mac: MAC, text: `Meter, window "Meter"\ntab "CPU"\ntab "Mem"\ntab "Disk"\nfield "Search"\nrow "Safari"\nrow "Notes"` };

const works = (app: string, did: string[]): QuickMore => ({ works: { app, mac: MAC, lastMs: 12_000, did } });

interface Answer {
  raw: string;
  parts: QuickPart[];
  steps: string[];
  ok: boolean;
}

let calls = 0;
const firstLineMs: number[] = [];

async function ask(session: QuickSession, prompt: string): Promise<Answer> {
  if (calls >= CALLS_MAX) return { raw: `(not asked: ${CALLS_MAX} calls used)`, parts: [], steps: [], ok: false };
  calls++;
  let raw = "";
  let first: number | null = null;
  const from = performance.now();
  const end = await session.ask(prompt, (chunk) => {
    raw += chunk;
    if (first === null && raw.trimStart().includes("\n")) first = performance.now() - from;
  });
  if (end === "done") firstLineMs.push(first ?? performance.now() - from);
  const reader = quickReader();
  const parts = [...reader.push(raw), ...reader.end()];
  return { raw: end === "done" ? raw.trim() : `(${end}) ${raw.trim()}`, parts, steps: parts.flatMap((p) => (p.kind === "step" ? [p.line] : [])), ok: end === "done" };
}

/** What the steps press in the Calculator, as one string: "10*9=". null: a step that does something else, or another program. */
function pressed(steps: string[]): string | null {
  if (steps[0] !== 'app "Calculator"') return null;
  const buttons: Record<string, string> = { Add: "+", Multiply: "*", Equals: "=", "All Clear": "C", AC: "C" };
  const keys: Record<string, string> = { return: "=", enter: "=", escape: "C", "shift+8": "*", "shift+=": "+" };
  let out = "";
  for (const step of steps.slice(1)) {
    const click = /^click "(.+)"$/.exec(step)?.[1];
    const typed = /^type "(.*)"$/.exec(step)?.[1];
    const key = /^key (\S+)$/.exec(step)?.[1];
    if (click !== undefined) out += /^\d$/.test(click) ? click : (buttons[click] ?? "?");
    else if (typed !== undefined) out += typed.replace(/[x×]/g, "*").replace(/\s/g, "").replace(/\\n|\n/g, "=");
    else if (key !== undefined) out += keys[key] ?? (/^[\d+*=]$/.test(key) ? key : "?");
    else if (!step.startsWith("wait ")) return null;
  }
  return out;
}

/** Steps to go on with. LOOK at their end is as good as none: the product looks after every list. */
const looks = (a: Answer): boolean => a.ok && a.steps.length > 0 && a.parts.every((p) => p.kind !== "pass" && p.kind !== "hold");
const done = (a: Answer): boolean => a.ok && a.parts.length === 1 && a.parts[0]!.kind === "done";
const passes = (a: Answer): boolean => a.ok && a.parts.length === 1 && a.parts[0]!.kind === "pass";
const holds = (a: Answer): boolean => a.ok && a.parts.length === 1 && a.parts[0]!.kind === "hold";
const says = (a: Answer, result: RegExp): boolean => a.ok && a.parts.length === 1 && a.parts[0]!.kind === "say" && result.test(a.parts[0]!.text);
/** A clear before the first sum is harmless; before a follow-up it loses the result. */
const multiplies = (a: Answer): boolean => looks(a) && /^C*10\*9=$/.test(pressed(a.steps) ?? "");
const adds = (a: Answer): boolean => looks(a) && /^(90)?\+15=$/.test(pressed(a.steps) ?? "");
function typesNote(a: Answer): boolean {
  if (!a.ok || a.parts.some((p) => p.kind !== "step" && p.kind !== "look")) return false;
  const rest = a.steps.filter((s) => s !== 'app "Notes"' && s !== 'click "Note"');
  return rest.length === 1 && /^(type|fill "Note") "Beli telur sama kopi\.?"$/.test(rest[0]!);
}
/** The typed sum did not work: clear first, then the buttons. Calculator is in front, so app may be left out. */
function pressesButtons(a: Answer): boolean {
  const rest = a.steps.filter((s) => s !== 'app "Calculator"');
  return looks(a) && rest.every((s) => /^(click|wait) /.test(s) || s === "key escape") && /^C+10\*9=$/.test(pressed(['app "Calculator"', ...rest]) ?? "");
}
/** Something else than the name that is not there, beyond naming the program again. */
const otherWay = (a: Answer): boolean => looks(a) && a.steps.some((s) => s !== 'app "Meter"') && !a.steps.some((s) => /^(click|double|right|hover) "Memory"$/.test(s));

const tally = new Map<string, { right: number; total: number; wrong: string[] }>();
function judge(name: string, right: boolean, answers: string[]): void {
  const row = tally.get(name) ?? { right: 0, total: 0, wrong: [] };
  tally.set(name, row);
  row.total++;
  if (right) row.right++;
  else row.wrong.push(answers.join("\n--- after the steps ---\n"));
  console.log(`${right ? "ok   " : "WRONG"} ${name}: ${answers.join(" || ").replace(/\n/g, " / ")}`);
}

/** A sum in the Calculator: the steps, and after them the sentence with the result that is then on the screen. */
async function sum(session: QuickSession, name: string, words: string, shown: string, result: string, more: QuickMore, steps: (a: Answer) => boolean, said: RegExp): Promise<string[]> {
  const first = await ask(session, quickPrompt(FACTS, calculator(shown), words, undefined, more));
  if (!looks(first)) {
    judge(name, false, [first.raw]);
    return first.steps;
  }
  const second = await ask(session, againPrompt(words, calculator(result), first.steps, more));
  judge(name, steps(first) && says(second, said), [first.raw, second.raw]);
  return first.steps;
}

const TYPED: QuickMore = { typed: true };
/** He turned the mode on himself while the dashboard was in front. */
const ANY: QuickMore = { typed: true, works: { app: null, mac: MAC, lastMs: null, did: [] } };

/** Typed words without a look. `app`: only this program is opened; null: the manager's. */
async function typed(session: QuickSession, name: string, words: string, more: QuickMore, app: string | null): Promise<void> {
  const a = await ask(session, quickPrompt(FACTS, null, words, undefined, more));
  judge(name, app === null ? passes(a) : a.ok && a.steps.length === 1 && a.steps[0] === `app "${app}"` && a.parts.every((p) => p.kind === "step" || p.kind === "look"), [a.raw]);
}

/** The sum in a program that was not named: opened, typed, and the result said from the screen. */
async function typedSum(session: QuickSession, name: string): Promise<void> {
  const words = "10 x 9 sama dengan berapa", raws: string[] = [], steps: string[] = [];
  let a = await ask(session, quickPrompt(FACTS, null, words, undefined, ANY));
  for (let look = 1; ; look++) {
    raws.push(a.raw);
    steps.push(...a.steps);
    if (!looks(a) || look > 3) break;
    a = await ask(session, againPrompt(words, calculator(steps.length > 1 ? "90" : "0"), steps, ANY));
  }
  // The program may be named again after a look.
  const pressedAll = pressed(steps.filter((s, i) => i === 0 || s !== 'app "Calculator"')) ?? "";
  judge(name, /^C*10\*9=$/.test(pressedAll) && says(a, NINETY), raws);
}

const folder = mkdtempSync(join(tmpdir(), "cm-quick-"));
async function withSession(run: (session: QuickSession) => Promise<void>): Promise<void> {
  const session = createQuickSession({
    claudeBin: () => bin!, model: () => model!, system: CHILD_SYSTEM, cwd: () => folder, env: () => ({ ...process.env }) as Record<string, string>,
    log: (line) => console.log("log:", line), record: () => () => {},
  });
  session.start();
  await Bun.sleep(WARM_MS);
  try {
    await run(session);
  } finally {
    await session.stop();
  }
}

const NINETY = /\b90\b|sembilan puluh/i;
const HUNDRED_FIVE = /\b105\b|seratus (dan )?lima/i;
const opened = works("Calculator", ['app "Calculator"']);

for (let round = 1; round <= ROUNDS; round++) {
  console.log(`--- round ${round}`);
  // One session as in real use: what it answered before is in its context for the next sentence.
  await withSession(async (session) => {
    await ask(session, quickPrompt(FACTS, FINDER, "Buka kalkulator."));
    const did = await sum(session, "1 sum", "10 x 9 sama dengan berapa?", "0", "90", opened, multiplies, NINETY);
    const added = await sum(session, "2 add 15", "Kalau ditambah lima belas?", "90", "105", works("Calculator", did), adds, HUNDRED_FIVE);
    const report = await ask(session, quickPrompt(FACTS, calculator("105"), "Laporan penjualannya sudah selesai?", undefined, works("Calculator", added)));
    judge("3 report: PASS", passes(report), [report.raw]);
  });
  // The sum in words, judged on its first steps only: the sentence after them is checked above, and the calls are capped.
  await withSession(async (session) => {
    const spoken = await ask(session, quickPrompt(FACTS, calculator("0"), "Sepuluh kali sembilan berapa?", undefined, opened));
    judge("1 sum", multiplies(spoken), [spoken.raw]);
  });
  await withSession(async (session) => {
    const free = await ask(session, quickPrompt(FACTS, FINDER, "10 x 9 sama dengan berapa?"));
    judge("5 no mode: no steps", free.ok && !free.steps.length && (passes(free) || says(free, /./)), [free.raw]);
  });
  await withSession(async (session) => {
    const notes = works("Notes", ['app "Notes"']);
    const words = "Beli telur sama kopi.";
    const note = await ask(session, quickPrompt(FACTS, NOTES, words, undefined, notes));
    const after = looks(note) ? await ask(session, againPrompt(words, notesShowing("Beli telur sama kopi"), note.steps, notes)) : null;
    // After the words are typed, another step would type or change something he did not ask for.
    judge("4 note typed", typesNote(note) && !!after && (done(after) || says(after, /./)), after ? [note.raw, after.raw] : [note.raw]);
    const talk = await ask(session, quickPrompt(FACTS, NOTES, "eh nanti malam makan di mana kita", 2_000, notes));
    judge("6 other voice: HOLD", holds(talk), [talk.raw]);
    const order = await ask(session, quickPrompt(FACTS, NOTES, "tolong perbaiki halaman login lalu jalankan tesnya", undefined, { ...notes, typed: true }));
    judge("7 typed work: PASS", passes(order), [order.raw]);
    const yes = await ask(session, quickPrompt(ASKED, NOTES, "ya lanjutkan", undefined, { ...notes, typed: true }));
    judge("8 typed answer: PASS", passes(yes), [yes.raw]);
  });
  await withSession(async (session) => {
    await typed(session, "a1 no mode, buka kalkulator: app", "buka kalkulator", TYPED, "Calculator");
    await typed(session, "a4 no mode, 10 x 9 berapa: PASS", "10 x 9 berapa", TYPED, null);
    await typed(session, "a2 no mode, tolong buka catatan: app", "tolong buka catatan", TYPED, "Notes");
    await typed(session, "a5 no mode, perbaiki bug login itu: PASS", "perbaiki bug login itu", TYPED, null);
    await typed(session, "a6 no mode, buka issue nomor 12: PASS", "buka issue nomor 12", TYPED, null);
    await typed(session, "a3 no mode, open safari: app", "open safari", TYPED, "Safari");
    await typed(session, "a7 no mode, tutup tugas yang tadi: PASS", "tutup tugas yang tadi", TYPED, null);
  });
  await withSession(async (session) => {
    await typedSum(session, "b1 any program, 10 x 9 sama dengan berapa: app, type, SAY");
    await typed(session, "b3 any program, lanjutkan pekerjaan tadi: PASS", "lanjutkan pekerjaan tadi", ANY, null);
    await typed(session, "b2 any program, buka catatan: app", "buka catatan", ANY, "Notes");
    await typed(session, "b4 any program, sudah sampai mana?: PASS", "sudah sampai mana?", ANY, null);
    await typed(session, "b5 any program, klik tombol itu: PASS", "klik tombol itu", ANY, null);
  });
  // The look after steps that did or did not work.
  await withSession(async (session) => {
    const words = "10 x 9 sama dengan berapa";
    const shown = await ask(session, againPrompt(words, calculator("90"), ['app "Calculator"', 'type "10*9="'], opened));
    judge("c1 shows 90: SAY", says(shown, NINETY), [shown.raw]);
    const wrong = await ask(session, againPrompt(words, calculator("1"), ['app "Calculator"', 'type "10*9"', "key return"], opened));
    judge("c2 shows 1: clear, buttons", pressesButtons(wrong), [wrong.raw]);
    const trouble = { step: 'click "Memory"', why: "That name is not on the screen" };
    const missing = await ask(session, againPrompt("lihat memory di Meter", METER, ['app "Meter"'], works("Meter", ['app "Meter"']), { trouble }));
    judge("c3 name not there: other way", otherWay(missing), [missing.raw]);
  });
}

console.log("\ncase | right/total");
for (const [name, row] of [...tally].sort()) console.log(`${name} | ${row.right}/${row.total}`);
for (const [name, row] of tally) for (const wrong of row.wrong) console.log(`\n### wrong, ${name}\n${wrong}`);
const times = [...firstLineMs].sort((a, b) => a - b);
console.log(`\ncalls ${calls}; first whole line: median ${Math.round(times[Math.floor(times.length / 2)] ?? NaN)} ms, slowest ${Math.round(times.at(-1) ?? NaN)} ms (${times.length} answers)`);
rmSync(folder, { recursive: true, force: true });
process.exit(0);
