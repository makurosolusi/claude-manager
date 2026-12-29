// `bun scripts/desktop.sweep.ts [--front] [--kit <kit>] [--only <id,id>] [--rounds <n>] [--out <file.json>] [--list]`:
// runs every scene of native/desktop/sweep/scenes.json through `claude-manager desktop do` and counts how often the
// engine told something else than what the test window's own journal says. See docs/plans/desktop-root-cause-t2081.md.
// Exit 0: no false success and no false failure; 1: there is one, or the options are wrong; 75: it could not run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import list from "../native/desktop/sweep/scenes.json" with { type: "json" };
import { KITS, read, said, summary, told, truth, verdict, type Happened, type Kit, type Result, type Scene } from "./desktop.sweep.judge.ts";

export const SCENES = list.scenes as Scene[];
const PAGE = join(import.meta.dir, "..", "native", "desktop", "sweep", "page.html");
const COULD_NOT_RUN = 75;
const IDLE_MS = 60_000, ANSWER_MS = 5_000, ENGINE_MS = 90_000, QUIT_MS = 2_000;
/** How long events may still come after the engine's answer. */
const LATE_MS = 600, VERY_LATE_MS = 2_000, VERY_LATE = new Set(["button-late", "button-busy"]);
const REOPENS = 3, VOIDS = 2;

/** One line of the window. */
export interface Line { ready?: string; kit?: string; holds?: string | null; front?: boolean; event?: string; value?: string; ms?: number }
export interface SweepWindow { send(line: object): void; ended: Promise<unknown>; kill(): void }
/** All that is not ours to decide. late: it did not end in time and was killed. */
export interface Outside {
  open(heard: (line: Line) => void): Promise<SweepWindow>;
  engine(args: string[], limitMs: number): Promise<{ code: number | null; out: string; err: string; late?: boolean }>;
  idleMs(): Promise<number>;
  locked(): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
  say(text: string): void;
  progress(text: string): void;
  save(path: string, text: string): Promise<void>;
  signal: AbortSignal;
}

interface Job { scene: Scene; kit: Kit; round: number }
interface Plan { front: boolean; list: boolean; out?: string; rounds: number; byKit: Map<Kit, Scene[]>; needFront: string[] }

/** What the options ask for, or what is wrong with them. */
function planOf(argv: string[]): Plan | string {
  let o;
  try {
    o = parseArgs({ args: argv, options: { front: { type: "boolean" }, list: { type: "boolean" }, kit: { type: "string" }, only: { type: "string" }, rounds: { type: "string" }, out: { type: "string" } } }).values;
  } catch (e) {
    return (e as Error).message.split(". ")[0]!;
  }
  const kits = KITS.filter((k) => o.kit === undefined || k === o.kit);
  if (!kits.length) return `There is no kit "${o.kit}"; the kits are ${KITS.join(", ")}.`;
  const only = o.only?.split(",").map((id) => id.trim());
  const unknown = only?.filter((id) => !SCENES.some((s) => s.id === id));
  if (unknown?.length) return `There is no scene "${unknown.join('", "')}" in scenes.json.`;
  const rounds = Number(o.rounds ?? 1);
  if (!Number.isSafeInteger(rounds) || rounds < 1) return `--rounds takes a whole number from 1, not "${o.rounds}".`;
  const asked = SCENES.filter((s) => (!only || only.includes(s.id)) && s.kits.some((k) => kits.includes(k)));
  const scenes = asked.filter((s) => o.front || !s.front);
  const needFront = asked.filter((s) => !scenes.includes(s)).map((s) => s.id);
  if (!scenes.length) return needFront.length ? `Nothing to run: ${needFront.join(", ")} needs --front.` : `Nothing to run: no scene asked for is there in ${o.kit}.`;
  const byKit = new Map(kits.map((k) => [k, scenes.filter((s) => s.kits.includes(k))] as const).filter(([, these]) => these.length));
  return { front: !!o.front, list: !!o.list, rounds, byKit, needFront, ...(o.out !== undefined && { out: o.out }) };
}

function listText({ front, rounds, byKit, needFront }: Plan): string {
  const all = [...byKit].map(([kit, scenes]) => `${kit} (${scenes.length}): ${scenes.map((s) => s.id).join(", ")}`);
  const count = [...byKit.values()].reduce((n, s) => n + s.length, 0) * rounds;
  return [`${front ? "in front" : "behind"}, ${count} scenes${rounds > 1 ? ` in ${rounds} rounds` : ""}`, ...all, ...(needFront.length ? [`only with --front: ${needFront.join(", ")}`] : [])].join("\n");
}

/** The window with its journal: `ask` ends with the answer that fits, or null when none came in time or the window ended. */
async function openWindow(outside: Outside) {
  const waiting = new Set<(line: Line) => void>();
  let events: Happened[] = [], gone = false;
  const it = await outside.open((line) => {
    if (line.ready !== undefined) events = []; // what came before belongs to the scene before
    if (line.event !== undefined) events.push({ event: line.event, ...(line.value !== undefined && { value: line.value }), ...(line.ms !== undefined && { ms: line.ms }) });
    else for (const w of waiting) w(line);
  });
  const ended = it.ended.then(() => { gone = true; return null; });
  return {
    events: () => [...events],
    gone: () => gone,
    async ask(line: object, fits: (answer: Line) => boolean, ms = ANSWER_MS): Promise<Line | null> {
      const { promise, resolve } = Promise.withResolvers<Line>();
      const wait = (answer: Line) => { if (fits(answer)) resolve(answer); };
      waiting.add(wait);
      try {
        if (!gone) it.send(line);
        return await Promise.race([promise, ended, outside.sleep(ms).then(() => null)]);
      } finally {
        waiting.delete(wait);
      }
    },
    async close() {
      if (!gone) it.send({ cmd: "quit" });
      await Promise.race([ended, outside.sleep(QUIT_MS)]);
      if (!gone) it.kill();
    },
  };
}
type Window = Awaited<ReturnType<typeof openWindow>>;

/** Why the run ends before its end, as a sentence. */
class Ended extends Error {}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function busyMac(outside: Outside): Promise<string | null> {
  if (await outside.locked()) return "The Mac is locked.";
  const idle = await outside.idleMs();
  return idle < IDLE_MS ? `This Mac was used ${Math.round(idle / 1000)} s ago; the sweep needs ${IDLE_MS / 1000} s without.` : null;
}

async function oneScene({ scene, kit, round }: Job, front: boolean, win: Window, outside: Outside, live: <T>(p: Promise<T>) => Promise<T>): Promise<Result> {
  const result: Result = { scene: scene.id, kit, round, verdict: "no result", events: [], holds: null };
  const none = (why: string): Result => ({ ...result, why: win.gone() ? "the window ended" : why });
  if (front && !(await live(win.ask({ cmd: "front" }, (l) => l.front === true)))) return none("the window did not come to the front");
  if (!(await live(win.ask({ scene: scene.id, kit }, (l) => l.ready === scene.id && l.kit === kit)))) return none("the window did not answer");

  const from = outside.now();
  const { code, out, err, late } = await live(outside.engine(["desktop", "do", "--json", ...(front ? [] : ["--behind", list.app]), ...scene.steps], ENGINE_MS));
  result.ms = outside.now() - from;
  result.answer = read(code, out, err);
  // The dashboard may still be at that list: the next scene must not run into it.
  if (late) await live(outside.engine(["desktop", "release"], ENGINE_MS));
  await live(outside.sleep(VERY_LATE.has(scene.id) ? VERY_LATE_MS : LATE_MS));
  const state = await live(win.ask({ cmd: "state" }, (l) => l.holds !== undefined));
  result.events = win.events();
  if (!front && result.events.some((e) => e.event === "active")) result.stole = true;
  if (!state) return none("the window did not say what it holds");
  result.holds = state.holds ?? null;

  const was = late ? null : told(result.answer);
  if (!was) return none(late ? `the engine did not answer in ${ENGINE_MS / 1000} s` : "the engine gave no answer that can be read");
  return { ...result, told: was, verdict: verdict(scene, truth(scene, result.events, result.holds), was) };
}

async function sweep(plan: Plan, outside: Outside): Promise<number> {
  const { front } = plan;
  const jobs: Job[] = Array.from({ length: plan.rounds }, (_, i) => [...plan.byKit].flatMap(([kit, scenes]) => scenes.map((scene) => ({ scene, kit, round: i + 1 })))).flat();
  const results = new Map<Job, Result>();
  const at = new Date(outside.now()).toISOString();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  aborted.catch(() => {}); // it may come while nobody waits; `live` throws it at the next step
  const abort = () => reject(new Ended("It was interrupted."));
  if (outside.signal.aborted) abort();
  else outside.signal.addEventListener("abort", abort, { once: true });
  const live = <T>(p: Promise<T>) => Promise.race([aborted, p]);
  let win: Window | undefined, reopened = 0, ended: string | undefined;

  const run = async (these: Job[]): Promise<Job[]> => {
    const again: Job[] = [];
    let voids = 0;
    for (const job of these) {
      const fresh = !win || win.gone(), first = !win;
      if (fresh) {
        if (win && ++reopened > REOPENS) throw new Ended(`The test window ended by itself ${reopened} times.`);
        win = await live(openWindow(outside));
      }
      // In front the engine's own input counts as use, so only the first look says something.
      const busy = !front || first ? await live(busyMac(outside)) : null;
      if (busy) throw new Ended(busy);
      if (fresh && !front) {
        // A program that was never active takes no keys behind.
        if (!(await live(win!.ask({ cmd: "front" }, (l) => l.front === true)))) outside.say("The test window did not come to the front once: keys behind may not reach it.");
        await live(win!.ask({ cmd: "back" }, (l) => l.front === false));
      }
      const before = results.get(job);
      const result = await oneScene(job, front, win!, outside, live);
      results.set(job, before ? { ...result, before } : result);
      outside.progress(`${results.size}/${jobs.length} ${job.scene.id} ${job.kit}: ${result.verdict}`);
      if (result.told !== "void") { voids = 0; continue; }
      again.push(job);
      if (++voids === VOIDS) throw new Ended(`Somebody uses the Mac, or the engine may not work now: ${said(result.answer!)}`);
    }
    return again;
  };

  try {
    await run(await run(jobs));
  } catch (e) {
    ended = errorText(e).replace(/[^.!?]$/, "$&.");
  }
  outside.signal.removeEventListener("abort", abort);
  if (win) {
    if (front) await win.ask({ cmd: "back" }, (l) => l.front === false, QUIT_MS);
    await win.close();
    const { code, err } = await outside.engine(["desktop", "release"], ENGINE_MS).catch((e: unknown) => ({ code: null, err: errorText(e) }));
    if (code !== 0) outside.say(`\`claude-manager desktop release\` did not go through: ${err.trim() || `exit ${code}`}`);
  }

  const all = [...results.values()];
  const judged = all.filter((r) => r.verdict !== "no result").length;
  outside.say(summary(all));
  if (ended) outside.say(`\nThe sweep stopped before its end: ${ended} ${jobs.length - all.length} of ${jobs.length} scenes were not run.`);
  if (plan.out !== undefined) {
    const raw = `${JSON.stringify({ at, front, rounds: plan.rounds, ...(ended && { ended }), results: all }, null, 2)}\n`;
    await outside.save(plan.out, raw).catch((e: unknown) => outside.say(`${plan.out} could not be written: ${errorText(e)}`));
  }
  if (ended || !judged) return COULD_NOT_RUN;
  return all.some((r) => r.verdict === "false success" || r.verdict === "false failure") ? 1 : 0;
}

export async function main(argv: string[], outside: Outside): Promise<number> {
  const plan = planOf(argv);
  if (typeof plan === "string") {
    outside.say(plan);
    return 1;
  }
  if (plan.list) {
    outside.say(listText(plan));
    return 0;
  }
  const busy = await busyMac(outside);
  if (busy) {
    outside.say(`${busy} Nothing was started.`);
    return COULD_NOT_RUN;
  }
  return sweep(plan, outside);
}

async function hear(from: ReadableStream<Uint8Array>, heard: (line: Line) => void): Promise<void> {
  let rest = "";
  const text = new TextDecoder();
  for await (const part of from) {
    const lines = (rest + text.decode(part, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("{")) heard(JSON.parse(line) as Line);
      else if (line.trim()) console.error(`test window: ${line}`);
    }
  }
}

/** The real window, engine and Mac. */
function thisMac(signal: AbortSignal, dir: () => string): Outside {
  let exe: Promise<string> | undefined;
  return {
    signal,
    async open(heard) {
      exe ??= import("./desktop.sweep.build.ts").then((b) => b.buildSweep(dir()));
      const p = Bun.spawn([await exe, "--page", PAGE], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      const kill = () => p.kill("SIGKILL");
      const heardAll = hear(p.stdout, heard).catch((e: Error) => {
        console.error(`test window: a line could not be read: ${e.message}`);
        kill();
      });
      return {
        send(line) {
          p.stdin.write(`${JSON.stringify(line)}\n`);
          void Promise.resolve(p.stdin.flush()).catch((e: Error) => console.error(`test window: it takes no more lines: ${e.message}`));
        },
        ended: Promise.all([p.exited, heardAll]),
        kill,
      };
    },
    async engine(args, limitMs) {
      // An interrupted run ends its list; the release after it must still go out.
      const p = Bun.spawn(["claude-manager", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", ...(args[1] === "do" && { signal }) });
      let late = false;
      const limit = setTimeout(() => { late = true; p.kill("SIGKILL"); }, limitMs);
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      clearTimeout(limit);
      return { code, out, err, late };
    },
    async idleMs() {
      const ns = /"HIDIdleTime" = (\d+)/.exec(await Bun.$`ioreg -c IOHIDSystem -d 4`.text())?.[1];
      if (!ns) throw new Error("ioreg does not say when this Mac was last used (HIDIdleTime)");
      return Number(ns) / 1e6;
    },
    async locked() {
      const users = JSON.parse(await Bun.$`ioreg -n Root -d1 -a | plutil -extract IOConsoleUsers json -o - -`.text()) as { CGSSessionScreenIsLocked?: boolean }[];
      return users.some((u) => u.CGSSessionScreenIsLocked === true);
    },
    now: () => Date.now(),
    sleep: Bun.sleep,
    say: (text) => console.log(text),
    progress: (text) => console.error(text),
    async save(path, text) { await Bun.write(path, text); },
  };
}

if (import.meta.main) {
  const stop = new AbortController();
  // Once: a second Ctrl-C ends it at once.
  for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => stop.abort());
  let made: string | undefined;
  const code = await main(process.argv.slice(2), thisMac(stop.signal, () => (made ??= mkdtempSync(join(tmpdir(), "cm-sweep-")))));
  if (made) rmSync(made, { recursive: true, force: true });
  process.exit(code);
}
