// `bun scripts/desktop.sweep.ts [--front] [--kit <kit>] [--only <id,id>] [--rounds <n>] [--out <file.json>] [--list]`:
// runs every scene of native/desktop/sweep/scenes.json through `claude-manager desktop do` and counts how often the
// engine told something else than what the test window's own journal says. See docs/plans/desktop-root-cause-t2081.md.
// Exit 0: no false success and no false failure; 1: there is one, or the options are wrong; 75: it could not run.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import list from "../native/desktop/sweep/scenes.json" with { type: "json" };
import { REFUSAL_TEXT } from "../src/desktop/desktop.words.ts";
import { actedUnasked, KITS, leaks, read, said, summary, tellsAll, told, truth, verdict, type Answer, type Happened, type Kit, type Result, type Scene } from "./desktop.sweep.judge.ts";

export const SCENES = list.scenes as Scene[];
const PAGE = join(import.meta.dir, "..", "native", "desktop", "sweep", "page.html");
const COULD_NOT_RUN = 75;
const IDLE_MS = 60_000, ANSWER_MS = 5_000, ENGINE_MS = 90_000, QUIT_MS = 2_000;
/** How long events may still come after the engine's answer. */
const LATE_MS = 600, VERY_LATE_MS = 2_000, VERY_LATE = new Set(["button-late", "button-busy", "win-slow"]);
/** OURS_MS: how long after an engine call its own input may still be counted. LOOK_MS, WAIT_MAX_MS: one wait for a free Mac. */
const OURS_MS = 150, LOOK_MS = 5_000, WAIT_MAX_MS = 30 * 60_000;
/** How long the window may try to come to the front by itself. */
const FRONT_MS = 100;
const REOPENS = 3, VOIDS = 2;

/** One line of the window. */
export interface Line { ready?: string; kit?: string; holds?: string | null; front?: boolean; event?: string; value?: string; ms?: number }
export interface SweepWindow { send(line: object): Promise<void>; ended: Promise<unknown>; kill(): void }
/** All that is not ours to decide. late: it did not end in time and was killed. */
export interface Outside {
  open(heard: (line: Line) => void): Promise<SweepWindow>;
  /** Brings the open window to the front from outside: macOS often refuses that to a program another one started. */
  raise(): Promise<void>;
  engine(args: string[], limitMs: number): Promise<{ code: number | null; out: string; err: string; late?: boolean }>;
  idleMs(): Promise<number>;
  locked(): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
  say(text: string): void;
  progress(text: string): void;
  save(path: string, text: string): Promise<void>;
  /** The folder of this run that `{files}` in a step stands for. The window fills it anew for each scene that needs it. */
  files(): string;
  /** Keeps what an open Open or Save window tells of itself now, and a picture, under this name. Only on GitHub's own Macs: it holds paths. */
  look?(name: string, engine?: unknown): Promise<void>;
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
  const send = async (line: object) => {
    if (gone) return;
    // It may have ended a moment ago: that shows as no answer, and must not end the run.
    try { await it.send(line); } catch (e) { outside.progress(`The test window takes no more lines: ${errorText(e)}`); }
  };
  return {
    events: () => [...events],
    gone: () => gone,
    async ask(line: object, fits: (answer: Line) => boolean, ms = ANSWER_MS): Promise<Line | null> {
      const { promise, resolve } = Promise.withResolvers<Line>();
      const wait = (answer: Line) => { if (fits(answer)) resolve(answer); };
      waiting.add(wait);
      try {
        void send(line);
        return await Promise.race([promise, ended, outside.sleep(ms).then(() => null)]);
      } finally {
        waiting.delete(wait);
      }
    },
    load(scene: string, kit: Kit) { return this.ask({ scene, kit }, (l) => l.ready === scene && l.kit === kit); },
    /** The command goes first: with it the window notes whom to give the front back to. */
    async front(): Promise<boolean> {
      const asked = this.ask({ cmd: "front" }, (l) => l.front === true).then((l) => l !== null);
      const alone = await Promise.race([asked, outside.sleep(FRONT_MS).then(() => undefined)]);
      if (alone !== undefined) return alone;
      void outside.raise();
      return asked;
    },
    async close() {
      void send({ cmd: "quit" });
      await Promise.race([ended, outside.sleep(QUIT_MS)]);
      if (!gone) it.kill();
    },
  };
}
type Window = Awaited<ReturnType<typeof openWindow>>;

/** Why the run ends before its end, as a sentence. */
class Ended extends Error {}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const LOCKED = "The Mac is locked.";
/** ours: when the engine's last call ended. It moves the mouse behind too, and macOS counts that as use: only what came later is the owner's. */
async function busyMac(outside: Outside, ours = -Infinity): Promise<string | null> {
  if (await outside.locked()) return LOCKED;
  const now = outside.now(), idle = await outside.idleMs();
  if (idle >= IDLE_MS || now - idle <= ours + OURS_MS) return null;
  return `This Mac was used ${Math.round(idle / 1000)} s ago; the sweep needs ${IDLE_MS / 1000} s without.`;
}

/** The engine stood back for the owner. A list that never started says so in words only. */
function forOwner({ run, words }: Answer): boolean {
  const why = run?.stop?.why;
  return (["paused", "away"] as const).some((r) => (run ? !!why && "refused" in why && why.refused === r : words.includes(REFUSAL_TEXT[r].split("<")[0]!)));
}

/** Gives the Mac back and withdraws an open question. */
async function release(outside: Outside): Promise<void> {
  const { code, err } = await outside.engine(["desktop", "release"], ENGINE_MS).catch((e: unknown) => ({ code: null, err: errorText(e) }));
  if (code !== 0) outside.say(`\`claude-manager desktop release\` did not go through: ${err.trim() || `exit ${code}`}`);
}

async function oneScene({ scene, kit, round }: Job, front: boolean, win: Window, outside: Outside, live: <T>(p: Promise<T>) => Promise<T>): Promise<Result> {
  const result: Result = { scene: scene.id, kit, round, verdict: "no result", events: [], holds: null };
  const none = (why: string): Result => ({ ...result, why: win.gone() ? "the window ended" : why });
  if (front && !(await live(win.front()))) return none("the window did not come to the front");
  const behind = front ? [] : ["--behind", list.app];
  // The engine acts only in a window its agent was shown, and every scene is a new window: look after each load.
  const loadAndLook = async () => {
    if (!(await live(win.load(scene.id, kit)))) return false;
    await live(outside.engine(["desktop", "see", ...behind], ENGINE_MS));
    return true;
  };
  if (!(await loadAndLook())) return none("the window did not answer");

  const from = outside.now(), args = ["desktop", "do", "--json", ...behind], steps = scene.steps.map((s) => s.replaceAll("{files}", outside.files()));
  const { code, out, err, late } = await live(outside.engine([...args, ...steps], ENGINE_MS));
  result.ms = outside.now() - from;
  result.answer = read(code, out, err);
  const was = late ? null : told(result.answer);
  // The dashboard may still be at that list, or the owner be left with a question of a test: the next scene must not run into it.
  if (late || was === "asked") await live(release(outside));
  // Such a window is still open now, as the engine left it.
  const look = was === "failed" && scene.id.startsWith("panel-") && !scene.right.includes("failed") ? outside.look : undefined;
  const name = `${scene.id}-${kit}-${round}`;
  if (look) await live(look(`${name}-end`, result.answer));
  await live(outside.sleep(VERY_LATE.has(scene.id) ? VERY_LATE_MS : LATE_MS));
  const state = await live(win.ask({ cmd: "state" }, (l) => l.holds !== undefined));
  result.events = win.events();
  if (!front && result.events.some((e) => e.event === "active")) result.stole = true;
  if (!state) return none("the window did not say what it holds");
  result.holds = state.holds ?? null;
  // Once more, one step at a time, to see the window before its step too. Nothing of it counts.
  if (look && (!front || (await live(win.front()))) && (await loadAndLook())) {
    let last: unknown;
    for (const [i, step] of steps.entries()) {
      if (i > 0) await live(look(`${name}-before`, last));
      const { code, out, err } = await live(outside.engine([...args, step], ENGINE_MS));
      last = read(code, out, err);
    }
    await live(look(`${name}-after`, last));
  }

  if (!was) return none(late ? `the engine did not answer in ${ENGINE_MS / 1000} s` : "the engine gave no answer that can be read");
  const really = truth(scene, result.events, result.holds);
  return { ...result, told: was, verdict: verdict(scene, really, was, actedUnasked(result.answer, really, result.events), tellsAll(scene, result.answer), leaks(scene, result.answer)) };
}

async function sweep(plan: Plan, mac: Outside): Promise<number> {
  const { front } = plan;
  let ours: number | undefined, raiseFailed = false;
  const outside: Outside = {
    ...mac,
    engine: (args, limitMs) => mac.engine(args, limitMs).finally(() => { ours = mac.now(); }),
    raise: () => mac.raise().catch((e) => {
      if (!raiseFailed) mac.say(`The test window could not be brought to the front: ${errorText(e)}`);
      raiseFailed = true;
    }),
  };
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

  /** Until nobody, the engine neither, used the Mac for a while. It looks for the first time after a pause, so that a refusal is not asked for again at once. */
  const free = async (busy: string) => {
    const from = outside.now();
    outside.progress(busy === LOCKED ? `The Mac is locked; the sweep goes on once it is unlocked and unused for ${IDLE_MS / 1000} s.` : `Somebody uses this Mac; the sweep goes on after ${IDLE_MS / 1000} s without.`);
    for (let why: string | null = busy; why; why = await live(busyMac(outside))) {
      if (outside.now() - from >= WAIT_MAX_MS) throw new Ended(why);
      await live(outside.sleep(LOOK_MS));
    }
  };

  const run = async (these: Job[]): Promise<Job[]> => {
    const again: Job[] = [];
    let voids = 0;
    for (let i = 0; i < these.length; i++) {
      const job = these[i]!;
      const fresh = !win || win.gone();
      if (fresh) {
        if (win && ++reopened > REOPENS) throw new Ended(`The test window ended by itself ${reopened} times.`);
        win = await live(openWindow(outside));
      }
      const busy = await live(busyMac(outside, ours));
      if (busy) await free(busy);
      // A program that has just started has no window yet that could come to the front. Without an answer the scene itself says so.
      if (fresh) await live(win!.load(job.scene.id, job.kit));
      if (fresh && !front) {
        // A program that was never active takes no keys behind.
        if (!(await live(win!.front()))) outside.say("The test window did not come to the front once: keys behind may not reach it.");
        await live(win!.ask({ cmd: "back" }, (l) => l.front === false));
      }
      const before = results.get(job);
      const result = await oneScene(job, front, win!, outside, live);
      results.set(job, before ? { ...result, before } : result);
      outside.progress(`${results.size}/${jobs.length} ${job.scene.id} ${job.kit}: ${result.verdict}`);
      if (result.told !== "void") { voids = 0; continue; }
      again.push(job);
      if (++voids < VOIDS) continue;
      const answer = result.answer!;
      const owner = (await live(busyMac(outside, ours))) ?? (forOwner(answer) ? said(answer) : null);
      if (!owner) throw new Ended(`Somebody uses the Mac, or the engine may not work now: ${said(answer)}`);
      await free(owner);
      again.splice(-VOIDS);
      i -= VOIDS;
      voids = 0;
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
    await release(outside);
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

/** Where the looks at a panel go, beside the other evidence of the job; undefined on any Mac but GitHub's own. */
export function looksFolder(env: Record<string, string | undefined>): string | undefined {
  return env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted" && env.RUNNER_TEMP ? join(env.RUNNER_TEMP, "desktop-ci") : undefined;
}

/** One look never ends the run: what went wrong with it is said, and stands in its file. */
export async function keepLook(folder: string, name: string, engine: unknown, exe: string | null, picture = ["/usr/sbin/screencapture", "-x"]): Promise<void> {
  const ran = async (cmd: string[]) => {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: ENGINE_MS });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`${cmd[0]} ended with ${code}: ${err.trim()}`);
    return out;
  };
  try {
    const told = exe === null ? { failed: "the look could not be built" } : await ran([exe]).then((out) => JSON.parse(out) as object, (e: unknown) => ({ failed: errorText(e) }));
    await Bun.write(join(folder, `look-${name}.json`), `${JSON.stringify({ engine, ...told }, null, 1)}\n`);
    await ran([...picture, join(folder, `look-${name}.png`)]);
  } catch (e) {
    console.error(`the look ${name} could not be kept: ${errorText(e)}`);
  }
}

/** The real window, engine and Mac. */
function thisMac(signal: AbortSignal, dir: () => string): Outside {
  let exe: Promise<string> | undefined, lookExe: Promise<string | null> | undefined;
  // The Open and Save windows are scenes in front only.
  const looks = process.argv.includes("--front") ? looksFolder(process.env) : undefined;
  const files = () => {
    const path = join(realpathSync(dir()), "files");
    mkdirSync(path, { recursive: true });
    return path;
  };
  return {
    signal,
    files,
    ...(looks !== undefined && { look: async (name: string, engine?: unknown) => keepLook(looks, name, engine, (await lookExe) ?? null) }),
    async open(heard) {
      exe ??= import("./desktop.sweep.build.ts").then((b) => b.buildSweep(dir()));
      // Now, since it takes most of a minute and a panel would wait for it.
      if (looks !== undefined) await (lookExe ??= import("./desktop.sweep.build.ts").then((b) => b.buildLook(dir())).catch((e: unknown) => {
        console.error(`the look at a panel could not be built: ${errorText(e)}`);
        return null;
      }));
      const p = Bun.spawn([await exe, "--page", PAGE, "--files", files()], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      const kill = () => p.kill("SIGKILL");
      const heardAll = hear(p.stdout, heard).catch((e: Error) => {
        console.error(`test window: a line could not be read: ${e.message}`);
        kill();
      });
      return {
        async send(line) {
          await p.stdin.write(`${JSON.stringify(line)}\n`);
          await p.stdin.flush();
        },
        ended: Promise.all([p.exited, heardAll]),
        kill,
      };
    },
    async raise() {
      if (!exe) throw new Error("there is no test window yet");
      const app = resolve(await exe, "../../.."); // <app>/Contents/MacOS/<program>
      const p = Bun.spawn(["/usr/bin/open", app], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
      if (code !== 0) throw new Error(err.trim() || `open ended with ${code}`);
    },
    async engine(args, limitMs) {
      // An interrupted run ends its look or list; the release after it must still go out.
      const p = Bun.spawn(["claude-manager", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", ...(args[1] !== "release" && { signal }) });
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
