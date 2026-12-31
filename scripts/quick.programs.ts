// `bun scripts/quick.programs.ts [--claude <path>] [--model <name>] [--words a|b] [--shots <folder>] [ids|all|new]`:
// typed orders for programs that no test of ours was made with, given to the product's own quick agent on this Mac (T-2674). Run by
// hand, never by `bun test`: it moves the mouse and calls the model. Everything between his words and the end of the order is the
// product's; here is only a desktop broker that runs the installed `claude-manager desktop`, and the verdict.
// Never add a rule for a program to the product because it fails here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { resolveClaudeBin } from "../src/claude/claude.bin.ts";
import { ONESHOT_ENV } from "../src/claude/claude.oneshot.ts";
import { spawnEnv } from "../src/claude/connections.spawn.ts";
import { BRAIN_RUN_ENV } from "../src/claude/run.env.ts";
import { loadConfigSync } from "../src/config/config.store.ts";
import { withoutNeeds } from "../src/desktop/desktop.controls.ts";
import { lookText } from "../src/desktop/desktop.look.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { ActResult, AgentCall, Ask, Reason, RunView, Snap, Step } from "../src/desktop/desktop.types.ts";
import { REFUSAL_TEXT } from "../src/desktop/desktop.words.ts";
import { machineName } from "../src/host/manager.label.ts";
import type { DesktopBroker, DesktopView } from "../src/server/desktop.broker.ts";
import { errorText } from "../src/server/desktop.deps.ts";
import { createQuickMode } from "../src/server/quick.mode.ts";
import { whyText } from "../src/server/quick.notes.ts";
import { createQuickSession, type QuickSession } from "../src/server/quick.session.ts";
import { createQuickSteps, QUICK_AGENT, type QuickRound } from "../src/server/quick.steps.ts";
import { createQuickTurns } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { QUICK_SYSTEM, type QuickFacts } from "../src/voice/quick.words.ts";

const BAD_OPTIONS = 2;
/** His page has the session started before he has typed an order. */
const WARM_MS = 3_000;
/** quick.api.ts gives its session the same. */
const NO_ATTACHMENTS_ENV = "CLAUDE_CODE_DISABLE_ATTACHMENTS";
const USAGE = "Usage: bun scripts/quick.programs.ts [--claude <path>] [--model <name>] [--words a|b] [--shots <folder>] [ids|all|new]";

// ---- The orders ----

/** said: in the sentence he is given. shown: on the screen when the order is over. */
interface Order { words: string; said?: RegExp; shown?: RegExp }
export interface Task { id: string; set?: "new"; a: Order; b?: Order }

export const TASKS: readonly Task[] = [
  { id: "calc", a: { words: "10 x 9 sama dengan berapa", said: /\b90\b/ }, b: { words: "12 x 7 sama dengan berapa", said: /\b84\b/ } },
  { id: "dict", a: { words: "cari arti kata serendipity di Dictionary", said: /./ }, b: { words: "cari arti kata ephemeral di Dictionary", said: /./ } },
  { id: "font", a: { words: "cari font Courier di Font Book", shown: /Searching/ }, b: { words: "cari font Georgia di Font Book", shown: /Georgia/ } },
  { id: "activity", a: { words: "di Activity Monitor, berapa memori yang terpakai?", said: /\d[.,]?\d* ?GB/ }, b: { words: "di Activity Monitor, berapa besar swap yang terpakai?", said: /\d[.,]?\d* ?(GB|MB|byte)/i } },
  { id: "sysinfo", a: { words: "di System Information, buka bagian Memory, berapa kapasitasnya?", said: /8 ?GB/ }, b: { words: "di System Information, buka Graphics/Displays, berapa resolusi layarnya?", said: /4480|2240|4[.,]5K/ } },
  { id: "stocks", a: { words: "di Stocks cari saham Microsoft, berapa harganya?", said: /\d{3}/ }, b: { words: "di Stocks cari saham Nvidia, berapa harganya?", said: /\d{2,}/ } },
  { id: "chess", a: { words: "di Chess, gerakkan pion e2 ke e4", shown: /white pawn, e4/i }, b: { words: "di Chess, gerakkan pion c2 ke c4", shown: /white pawn, c4/i } },
  { id: "color", a: { words: "di Digital Color Meter, ubah pilihannya ke Display in sRGB", shown: /Display in sRGB/ }, b: { words: "di Digital Color Meter, ubah pilihannya ke Display in Adobe RGB", shown: /Display in Adobe RGB/ } },
  { id: "clock", a: { words: "di Clock, jam berapa sekarang di Cupertino?", said: /\d{1,2}[.:]\d\d/ }, b: { words: "di Clock, jam berapa sekarang di Paris?", said: /\d{1,2}[.:]\d\d/ } },
  { id: "audio", a: { words: "di Audio MIDI Setup, berapa sample rate pengeras suara iMac?", said: /4[48][.,\d ]*0?|kHz|Hz/ }, b: { words: "di Audio MIDI Setup, berapa sample rate mikrofon iMac?", said: /4[48][.,\d ]*0?|kHz|Hz/ } },
  { id: "grapher", a: { words: "di Grapher, buat grafik 2D baru untuk y = sin(x)", shown: /sin/ }, b: { words: "di Grapher, buat grafik 2D baru untuk y = cos(x)", shown: /cos/ } },
  { id: "stickies", a: { words: "di Stickies, tulis beli kopi", shown: /beli kopi/i } },
  { id: "contacts", a: { words: "di Contacts, cari Apple", shown: /Apple/ } },
  { id: "maps", a: { words: "di Maps, cari Monas Jakarta", shown: /Monas|Monumen Nasional|National Monument/i } },
  { id: "calendar", a: { words: "di Calendar, tampilkan per bulan", shown: /December 2026|Desember 2026/i } },
  { id: "freeform", a: { words: "di Freeform, buat papan baru", shown: /Untitled|board/i } },
  { id: "voice", a: { words: "di Voice Memos, ada berapa rekaman?", said: /\d|tidak ada|belum ada|no recording/i } },
  { id: "colorsync", set: "new", a: { words: "di ColorSync Utility, buka daftar Profiles", shown: /Installed|sRGB/ } },
  { id: "console", set: "new", a: { words: "di Console, buka Crash Reports, ada berapa laporan?", said: /\d|tidak ada|belum ada|kosong/i } },
  { id: "podcasts", set: "new", a: { words: "di Podcasts, cari BBC Global News", shown: /Global News/i } },
  { id: "tips", set: "new", a: { words: "di Tips, cari screenshot", shown: /screenshot/i } },
  { id: "capture", set: "new", a: { words: "di Image Capture, ada kamera atau pemindai yang tersambung?", said: /tidak|belum|kosong/i } },
  { id: "print", set: "new", a: { words: "di Print Center, ada berapa pekerjaan cetak?", said: /\d|tidak|belum|kosong/i } },
  { id: "store", set: "new", a: { words: "di App Store, cari Telegram", shown: /Telegram/ } },
  { id: "script", set: "new", a: { words: "di Script Editor, buat skrip baru berisi return 5", shown: /return 5/ } },
  { id: "automator", set: "new", a: { words: "di Automator, buat Workflow baru", shown: /Untitled|Run AppleScript|Library/ } },
  { id: "settings", set: "new", a: { words: "di System Settings, buka Login Items & Extensions", shown: /Open at Login|Allow in the Background/i } },
  { id: "quotes", set: "new", a: { words: 'di Script Editor, buat skrip baru berisi display dialog "halo"', shown: /display dialog/ } },
  { id: "shortcuts", set: "new", a: { words: "di Shortcuts, buka Gallery", shown: /Gallery/ } },
  { id: "terminal", set: "new", a: { words: "di Terminal, buka jendela baru", shown: /-bash|-zsh/ } },
  { id: "weather", set: "new", a: { words: "di Weather, cari Bandung, berapa suhunya?", said: /\d+ ?(°|derajat)/ } },
  { id: "disk", set: "new", a: { words: "di Disk Utility, berapa ruang yang masih kosong di Macintosh HD?", said: /\d+([.,]\d+)? ?GB/ } },
];

/** The tasks of `ids`, or the ids nobody knows. `all`: those the release is measured with. */
export function pickTasks(ids: string[]): Task[] | { unknown: string[] } {
  const asked = ids.flatMap((id) => id.split(",")).filter(Boolean);
  if (!asked.length) asked.push("all");
  const unknown = asked.filter((id) => id !== "all" && id !== "new" && !TASKS.some((t) => t.id === id));
  if (unknown.length) return { unknown };
  return TASKS.filter((t) => asked.includes(t.id) || asked.includes(t.set ?? "all"));
}

export type Verdict = "RIGHT" | "WRONG AND CALLED DONE" | "RIGHT BUT NOT CLAIMED" | "NOT DONE, SAID SO";

/** Claimed as his page has it (`progress` in src/web/lib/screen.typed.ts): over, with nothing left for the manager. */
export function judge(order: Order, out: QuickOut, screen: string): { verdict: Verdict; how: string } {
  const claimed = out.kind === "steps" && !out.more && !out.note;
  const right = order.said ? order.said.test(out.said ?? "") : order.shown!.test(screen);
  const pass = out.late ? "no answer in time" : out.busy ? "another order stood in the way" : "left to the manager";
  return {
    verdict: claimed ? (right ? "RIGHT" : "WRONG AND CALLED DONE") : right ? "RIGHT BUT NOT CLAIMED" : "NOT DONE, SAID SO",
    how: claimed ? (out.said === undefined ? "done" : "said") : (out.why ?? pass),
  };
}

// ---- The desktop broker, through the installed command ----

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** How each refusal begins when the command prints it. What has no words of its own there is `bad-input`. */
const REFUSALS = (Object.entries(REFUSAL_TEXT) as [Reason, string][]).filter(([reason]) => reason !== "bad-input")
  .map(([reason, text]) => ({ reason, form: new RegExp(`^${text.split(/<(?:name|n|typed|what)>/).map(escaped).join(".*?")}`, "s") }));
const HELD = /^The owner is asked: "(\S+) ?(.*) in (.*)\?"\./s;
const KNOWN_DONE = /^(\d+) of \d+ steps are known to be done\.\n/;

type NotDone = Exclude<ActResult, { ok: true }>;

/** What the command said instead of doing it, as the broker answered it. Null: it broke, and nobody refused anything. */
export function refusalOf(said: string): NotDone | null {
  const text = said.trim();
  if (!text || /^error:/m.test(text)) return null;
  const [, verb, name, app] = HELD.exec(text) ?? [];
  if (verb) return { ok: false, held: { verb, name, app } as Ask };
  return { ok: false, refused: REFUSALS.find((r) => r.form.test(text))?.reason ?? "bad-input", message: text };
}

/** The JSON behind the line that says what it is; null when there is none. */
function jsonOf(out: string): unknown {
  const at = out.search(/^\{/m);
  if (at < 0) return null;
  try {
    return JSON.parse(out.slice(at));
  } catch {
    return null; // the caller tells of the whole output
  }
}

const VIEW: DesktopView = {
  state: "ready", grants: { ax: true, screen: true }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null,
  seen: null, halted: null, behind: null, away: null,
};
const SAID_MAX = 300;
const PICTURE = /^data:image\/\w+;base64,(\S+)$/m;

/** One order's way to the Mac. `written`: the whole line of a step, which itself holds a long one cut. */
export function createDesk(d: { command: string; written(step: Step): string; tell(line: string): void }) {
  /** One command after the other: their order on the way to the dashboard is the order they were sent in. */
  let last: Promise<unknown> = Promise.resolve();
  /** The line numbers the steps of the last list have for the caller. */
  let lines: number[] = [];
  /** The last list stopped at a question. */
  let held: string | null = null;
  let text = "";

  async function run(args: string[], stdin: string | null, signal?: AbortSignal): Promise<{ out: string; no: NotDone | null }> {
    if (signal?.aborted) return { out: "", no: { ok: false, refused: "see-first", message: "It was cancelled before it was sent." } };
    const p = Bun.spawn([d.command, "desktop", ...args], { stdin: stdin === null ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe", env: process.env, signal });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (jsonOf(out) || (code === 0 && !args.includes("--json"))) return { out, no: null };
    const no = code === 0 ? null : refusalOf(err);
    if (!no && !signal?.aborted) throw new Error(`desktop ${args[0]}: exit ${code}, no answer that can be read: ${(err.trim() || out.trim() || "(it printed nothing)").slice(0, SAID_MAX)}`);
    return { out, no: no ?? { ok: false, refused: "see-first", message: "It was cancelled." } };
  }
  function command(args: string[], stdin: string | null = null, signal?: AbortSignal) {
    const mine = last.then(() => run(args, stdin, signal));
    last = mine.catch(() => {}); // `mine` tells whoever sent it
    return mine;
  }

  /** `image` in the command's own answer is a path at most. */
  const bare = ({ image: _, ...snap }: Snap): Snap => ((text = lookText(snap, null)), snap);

  /** The picture of the look that just answered. */
  async function picture(signal?: AbortSignal): Promise<{ image?: string }> {
    const image = PICTURE.exec((await command(["picture"], null, signal)).out)?.[1];
    return image ? { image } : (d.tell("that look had no picture, so the model got none"), {});
  }

  async function see(call: Extract<AgentCall, { do: "see" }>, signal?: AbortSignal): Promise<ActResult> {
    const { out, no } = await command(["see", "--json", ...(call.image ? [] : ["--no-image"]), ...(call.behind === undefined ? [] : ["--behind", call.behind])], null, signal);
    if (no) return no;
    const snap = jsonOf(out) as Snap;
    if (!Array.isArray(snap.nodes)) throw new Error(`desktop see: an answer without the window: ${out.slice(0, SAID_MAX)}`);
    return { ok: true, snap: { ...bare(snap), ...(call.image ? await picture(signal) : {}) } };
  }

  async function list(args: string[], steps: Step[] | null, signal?: AbortSignal): Promise<ActResult> {
    held = null;
    if (steps) lines = steps.map((s) => s.line);
    const { out, no } = await command(["do", ...args, "--json"], steps && steps.map(d.written).join("\n"), signal);
    if (no) return "refused" in no && steps ? begun(no, steps) : no;
    const got = jsonOf(out) as RunView;
    if (!Array.isArray(got.done) || !Array.isArray(got.left)) throw new Error(`desktop do: an answer without the steps: ${out.slice(0, SAID_MAX)}`);
    const own = <T extends { line: number }>(x: T): T => ({ ...x, line: lines[x.line - 1] ?? x.line });
    const { snap, stop } = got;
    if (stop && "held" in stop.why) {
      const { verb, name, app } = stop.why.held;
      d.tell((held = `the owner is asked: ${verb} "${name}" in ${app}`));
    }
    return { ok: true, run: { ...got, more: false, done: got.done.map(own), left: got.left.map(own), ...(stop && { stop: own(stop) }), snap: snap && bare(snap) } };
  }

  /** The command says how many steps went before the dashboard refused the rest. */
  function begun(no: NotDone & { message: string }, steps: Step[]): ActResult {
    const known = Number(KNOWN_DONE.exec(no.message)?.[1] ?? 0);
    if (!known) return no;
    const why = refusalOf(no.message.replace(KNOWN_DONE, "")) ?? no;
    const left = steps.slice(known);
    return { ok: true, run: { id: "", of: steps.length, ms: 0, more: false, done: steps.slice(0, known).map(({ line }) => ({ line })), left, stop: { line: (left[0] ?? steps.at(-1)!).line, why } } };
  }

  async function agent(call: AgentCall, signal?: AbortSignal): Promise<ActResult> {
    switch (call.do) {
      case "see": return see(call, signal);
      case "run":
        return list(["-", ...(call.snap === undefined ? [] : ["--snap", call.snap]), ...(call.behind === undefined ? [] : ["--behind", call.behind])], withoutNeeds(call.steps), signal);
      case "rest": return list(["--rest"], null, signal);
      case "wait":
        // Nobody answers questions here, which is a no: the order must not wait two minutes for it.
        if (held) return { ok: false, refused: "denied", message: `${held}; nobody answers here` };
        return (await command(["wait", "--timeout", "1s"], null, signal)).no ?? { ok: true };
      case "release": return (await command(["release", ...(call.close ? ["--close"] : [])], null, signal)).no ?? { ok: true };
      default: throw new Error(`the quick agent never asked for "${call.do}" before: this script does not know it`);
    }
  }

  const told: DesktopBroker["agent"] = async (call, signal) => {
    try {
      return await agent(call, signal);
    } catch (err) {
      d.tell(errorText(err)); // the product says only that the helper did not answer
      throw err;
    }
  };
  return { agent: told, view: () => VIEW, status: async () => VIEW, idle: () => last, /** The last window it saw, as the model reads it. */ text: () => text };
}

// ---- One order, as his page gives it ----

const FACTS: QuickFacts = { busy: null, sinceMs: null, unanswered: [], lastReply: "Laporan penjualan sudah selesai.", tasks: ["Laporan penjualan"], name: "Amel" };
const MANAGER = "quick-programs", PAGE = "quick-programs";

export interface Rig {
  command: string;
  /** The model behind the product's prompt. */
  session(log: (line: string) => void): QuickSession;
  warmMs: number;
  /** Where the window as each order left it is kept: what a program draws is in no list, so a person looks. */
  shots?: string;
}

const after = (ms: number, fn: () => void) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};
const oneLine = (s: string) => s.trim().replace(/\s*\n\s*/g, " / ");

export async function runOrder(id: string, order: Order, rig: Rig): Promise<{ verdict: Verdict; block: string }> {
  const block: string[] = [];
  const tell = (line: string) => void block.push(`      ${oneLine(line)}`);
  let answers = 0;
  let told = "";
  /** Every line as the model wrote it, newest last. */
  const written: string[] = [];

  const plain = rig.session(tell);
  const session: QuickSession = {
    ...plain,
    async ask(prompt, onText, image) {
      let raw = "";
      const at = block.push("") - 1;
      const n = ++answers;
      told = "";
      const how = await plain.ask(prompt, (chunk) => ((raw += chunk), onText(chunk)), image);
      block[at] = `  [${n}] ${how === "done" ? "" : `(${how}) `}${oneLine(raw)}`;
      return how;
    },
  };

  /** A long step comes back cut: the line it was read from has the same meaning. */
  function whole({ line: _, ...step }: Step): string {
    if (!step.text.endsWith("…")) return step.text;
    const found = written.findLast((line) => {
      const read = parseSteps(line, { snap: "any", readSvg: () => "" });
      return read.ok && Bun.deepEquals({ ...read.steps[0]!, line: 0 }, { ...step, line: 0 });
    });
    if (found === undefined) throw new Error("the whole line of a long step is not known, so it was not sent");
    return found;
  }

  /** Several rounds of one answer tell of the same step. */
  function failed(r: QuickRound): QuickRound {
    if (!r.why) return r;
    const line = `not done: ${r.failed ?? r.left[0] ?? "(no step)"}. Why: ${r.why}: ${r.because ?? whyText(r.why)}`;
    if (line !== told) tell((told = line));
    return r;
  }

  const desk = createDesk({ command: rig.command, written: whole, tell });
  const mac = () => machineName();
  const steps = createQuickSteps({ broker: desk, mac, after });
  const mode = createQuickMode({ broker: desk, mac, now: Date.now });
  const turns = createQuickTurns({
    session, mode, mac, after,
    steps: {
      look: steps.look,
      order(how) {
        const q = steps.order(how);
        return {
          ...q,
          add: (lines) => (written.push(...lines.split("\n").map((l) => l.trim())), q.add(lines)),
          rest: (over) => q.rest(over).then(failed),
          end: () => q.end().then(failed),
        };
      },
    },
    past: { keep() {}, drop() {}, reword() {} }, // his chat must not show these
    facts: async () => FACTS,
    say: async () => true, // typed words are never spoken to him
    alert() {},
    now: Date.now,
    log: tell,
  });
  const call = (what: QuickCall["do"], turn: number, more: Partial<QuickCall> = {}) => turns.handle({ do: what, managerId: MANAGER, page: PAGE, turn, ...more });

  let out: QuickOut = { kind: "pass", mac: mac() };
  let from = performance.now(), ms = 0, screen = "";
  try {
    await call("start", 0, { typed: true });
    await Bun.sleep(rig.warmMs);
    await call("on", 0);
    // He types in the dashboard, which is a browser, so his mode knows no program; here a terminal may be in front.
    mode.end(MANAGER);
    mode.use(MANAGER, null);
    await desk.idle();

    from = performance.now();
    const words = { text: order.words, typed: true as const };
    await call("hint", 1, words);
    out = await call("go", 1, words);
    while (out.more) out = await call("more", 1);
    ms = performance.now() - from;
    if (out.note) await call("told", 1);
    if (order.shown || rig.shots) {
      const now = await desk.agent({ agent: QUICK_AGENT, do: "see", image: rig.shots !== undefined });
      if (!now.ok) tell(`the screen could not be read at the end: judged by the last look`);
      const image = now.ok && "snap" in now ? now.snap?.image : undefined;
      if (rig.shots && image) await Bun.write(join(rig.shots, `${id}.jpg`), Buffer.from(image, "base64"));
      screen = desk.text();
    }
  } catch (err) {
    tell(`the order broke: ${errorText(err)}`);
    screen = desk.text();
    ms ||= performance.now() - from;
  }
  await turns.stop();
  // What went wrong there stands in the block already.
  const closed = await desk.agent({ agent: QUICK_AGENT, do: "release", close: true }).catch(() => null);
  if (!closed?.ok) tell("its windows may still be open");

  const { verdict, how } = judge(order, out, screen);
  const head = [verdict, id, `${Math.round(ms / 1000)} s`, how, ...(out.said === undefined ? [] : [`"${oneLine(out.said)}"`])].join(" | ");
  return { verdict, block: [head, ...block].join("\n") };
}

// ---- The run ----

/** As `realTurns` in src/server/quick.api.ts makes it. */
function realSession(folder: string, claude: string | undefined, model: string | undefined): Rig["session"] {
  const env = () => {
    const set = Object.entries(spawnEnv(process.env)).filter((e): e is [string, string] => e[1] !== undefined);
    return { ...Object.fromEntries(set), [ONESHOT_ENV]: "1", [BRAIN_RUN_ENV]: "1", [NO_ATTACHMENTS_ENV]: "1" };
  };
  return (log) => createQuickSession({
    claudeBin: () => claude ?? resolveClaudeBin().path, model: () => model ?? loadConfigSync().tiers.work, system: QUICK_SYSTEM, cwd: () => folder, env, log,
    record: () => () => {}, // no use of his that the dashboard should count
  });
}

function read(args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, strict: true,
    options: { claude: { type: "string" }, model: { type: "string" }, words: { type: "string", default: "b" }, shots: { type: "string" } },
  });
  if (values.words !== "a" && values.words !== "b") throw new Error("--words is a or b.");
  const words: "a" | "b" = values.words;
  const tasks = pickTasks(positionals);
  if ("unknown" in tasks) throw new Error(`No order is called ${tasks.unknown.join(", ")}. Known: ${TASKS.map((t) => t.id).join(", ")}, all, new.`);
  const command = Bun.which("claude-manager", { PATH: process.env.PATH ?? "" });
  if (!command) throw new Error("claude-manager is not in PATH.");
  return { ...values, words, tasks, command };
}

export async function main(args: string[], print: (text: string) => void, made: Partial<Pick<Rig, "session" | "warmMs">> = {}): Promise<number> {
  let o: ReturnType<typeof read>;
  try {
    o = read(args);
  } catch (err) {
    print(`${errorText(err)}\n${USAGE}`);
    return BAD_OPTIONS;
  }
  const folder = mkdtempSync(join(tmpdir(), "cm-programs-"));
  const rig: Rig = { command: o.command, session: realSession(folder, o.claude, o.model), warmMs: WARM_MS, shots: o.shots, ...made };
  const verdicts: Verdict[] = [];
  try {
    for (const task of o.tasks) {
      const { verdict, block } = await runOrder(task.id, task[o.words] ?? task.a, rig);
      verdicts.push(verdict);
      print(block);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const count = (v: Verdict) => verdicts.filter((x) => x === v).length;
  print(`${count("RIGHT")}/${verdicts.length}, wrong done ${count("WRONG AND CALLED DONE")}`);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), (text) => console.log(text)));
