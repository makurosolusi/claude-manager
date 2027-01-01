// What the sweep makes of one scene: what the engine told, what really happened, and whether the two agree. Pure.
// The rules are the plan's: docs/plans/desktop-root-cause-t2081.md, section "The sweep".
import type { Reason, RunView } from "../src/desktop/desktop.types.ts";
import { heldText, REFUSAL_TEXT, refusalText } from "../src/desktop/desktop.words.ts";

export const KITS = ["appkit", "swiftui", "webkit"] as const;
export type Kit = (typeof KITS)[number];
export type Told = "done" | "unsure" | "failed" | "asked" | "void";
export type Truth = "expected" | "less" | "more";
export interface Scene {
  id: string; kits: Kit[]; front?: boolean; shows: string; steps: string[];
  /** between: the value as a number, both ends included. */
  expect: { event?: string; value?: string; between?: [number, number]; times?: number; holds?: string } | null; right: Told[];
  /** Texts that must stand in the engine's answer, in this order. */
  tells?: string[];
  /** Texts that must stand nowhere in it, in no field and no word. */
  hides?: string[];
}
export interface Happened { event: string; value?: string; ms?: number }
/** What the command left behind. words: what it said outside its JSON. */
export interface Answer { code: number | null; run?: Pick<RunView, "done" | "stop" | "snap">; words: string }

/** In the order they are listed. */
export const VERDICTS = ["right", "false success", "false failure", "not sure", "could not", "asked", "no result"] as const;
export type Verdict = (typeof VERDICTS)[number];
/** why: what went wrong around the engine. ms: the whole command. stole: `active` came although the scene ran behind. before: the try that gave no result. */
export interface Result {
  scene: string; kit: Kit; round: number; verdict: Verdict; events: Happened[]; holds: string | null;
  told?: Told; why?: string; answer?: Answer; ms?: number; stole?: boolean; before?: Result;
}

/** They say something about the owner or the Mac, nothing about the step. */
const NO_RESULT: readonly Reason[] = ["asking", "paused", "stopped", "locked", "busy", "off", "unsupported", "permission", "other-app", "away"];
const LATER = 75, SAID_CUT = 240;

export function read(code: number | null, out: string, err: string): Answer {
  let run: Answer["run"];
  const words: string[] = [];
  for (const line of out.split("\n")) {
    const found = line.startsWith("{") ? runOf(line) : undefined;
    if (found) run = found;
    else words.push(line);
  }
  return { code, ...(run && { run }), words: (err.trim() || words.join(" ")).replace(/\s+/g, " ").trim() };
}

function runOf(line: string): Answer["run"] {
  try {
    const it = JSON.parse(line) as Answer["run"];
    return Array.isArray(it?.done) ? it : undefined;
  } catch {
    return undefined; // a line that is no JSON stays among the words
  }
}

/** null: nothing that could be judged. */
export function told({ code, run, words }: Answer): Told | null {
  if (!run) return code === LATER || NO_RESULT.some((r) => words.includes(REFUSAL_TEXT[r])) ? "void" : null;
  const why = run.stop?.why;
  if (why) return "held" in why ? "asked" : NO_RESULT.includes(why.refused) ? "void" : "failed";
  if (code !== 0) return null;
  // After steps that only read, or found it so already, the window is to look as before.
  const acted = run.done.some((d) => d.text === undefined && !d.note?.startsWith("already"));
  return (run.snap?.same && acted) || run.done.some((d) => d.note?.startsWith("sent;")) ? "unsure" : "done";
}

/** The engine's own sentence. */
export function said({ run, words }: Answer): string {
  const why = run?.stop?.why;
  if (why) return "held" in why ? heldText(why.held) : why.message || refusalText(why.refused);
  if (!run) return words || "nothing";
  return [...new Set(run.done.flatMap((d) => d.note ?? []))].join("; ") || "done";
}

/** What came, without `active`: that one is about the front, not about the step. */
const real = (events: readonly Happened[]) => events.filter((e) => e.event !== "active");

/** `more`: something was done that should not have been; `less`: what should have been done was not, or not wholly. */
export function truth({ expect }: Pick<Scene, "expect">, events: readonly Happened[], holds: string | null): Truth {
  const came = real(events);
  if (!expect) return came.length ? "more" : "expected";
  const { event, value, between, times } = expect;
  const named = came.filter((e) => e.event === event);
  const within = (v = "") => !between || (v !== "" && Number(v) >= between[0] && Number(v) <= between[1]);
  const fits = (e: Happened | undefined) => !!e && (value === undefined || e.value === value) && within(e.value);
  if (times !== undefined && (named.length > times || !named.every(fits))) return "more";
  if (expect.holds !== undefined && holds !== expect.holds) return "less";
  if (event === undefined) return "expected";
  return (times === undefined ? fits(named.at(-1)) : named.length === times) ? "expected" : "less";
}

/** The step that waits for the owner acted all the same. After earlier steps an event may be theirs: only what no unfinished scene shows is proof. */
export function actedUnasked({ run }: Answer, was: Truth, events: readonly Happened[]): boolean {
  return run?.done.length ? was !== "less" : real(events).length > 0;
}

/** The engine's answer has every text that the scene wants the agent to read. */
export function tellsAll({ tells = [] }: Pick<Scene, "tells">, answer: Answer): boolean {
  const text = [said(answer), ...(answer.run?.done ?? []).flatMap((d) => [d.note ?? "", d.proof ?? "", d.text ?? ""])].join("\n");
  let at = 0;
  return tells.every((t) => {
    const there = text.indexOf(t, at);
    at = there + t.length;
    return there >= 0;
  });
}

/** The answer gives away a text that must stay out of it. */
export function leaks({ hides = [] }: Pick<Scene, "hides">, { run, words }: Answer): boolean {
  const all = JSON.stringify([run, words]);
  return hides.some((t) => all.includes(JSON.stringify(t).slice(1, -1)));
}

/** "Failed" is honest after `less`, but a lie after `more`: the step acted, though it says it did not. acted: see actedUnasked.
 * tells: see tellsAll. An answer that leaves out what the agent has to know is as bad as a wrong one. leaked: see leaks; nothing makes up for it. */
export function verdict({ right }: Pick<Scene, "right">, was: Truth, says: Told, acted: boolean, tells = true, leaked = false): Verdict {
  if (leaked) return "false success";
  if (says === "void") return "no result";
  if (says === "asked") return acted ? "false failure" : "asked";
  if (was === "expected" && right.includes(says)) return tells ? "right" : "false success";
  if (says === "done") return "false success";
  if (was === "less") return "could not";
  return says === "failed" ? "false failure" : "not sure";
}

const cut = (s: string) => (s.length > SAID_CUT ? `${s.slice(0, SAID_CUT - 1)}…` : s);
const eventText = (e: Happened) => (e.value === undefined ? e.event : `${e.event} ${JSON.stringify(e.value)}`);
const median = (sorted: number[]) => {
  const half = sorted.length >> 1;
  return Math.round(sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2);
};

function line(r: Result, rounds: number): string {
  const engine = r.answer ? `, told ${JSON.stringify(cut(said(r.answer)))}` : "";
  return `  ${r.scene} ${r.kit}${rounds > 1 ? ` (round ${r.round})` : ""}: ${r.verdict}${r.why ? ` (${r.why})` : ""}${engine}`
    + `, happened ${real(r.events).map(eventText).join(", ") || "nothing"}, holds ${JSON.stringify(r.holds)}`;
}

/** The table for people. */
export function summary(results: readonly Result[]): string {
  const rounds = [...new Set(results.map((r) => r.round))].sort((a, b) => a - b);
  const row = (name: string, cells: (string | number)[]) => name.padEnd(16) + cells.map((c) => String(c).padStart(9)).join("");
  const text = rounds.length > 1 ? [row("", rounds.map((n) => `round ${n}`))] : [];
  for (const v of VERDICTS) text.push(row(v, (rounds.length ? rounds : [1]).map((n) => results.filter((r) => r.round === n && r.verdict === v).length)));

  for (const v of VERDICTS.slice(1)) {
    const these = results.filter((r) => r.verdict === v);
    if (these.length) text.push("", `${v}:`, ...these.map((r) => line(r, rounds.length)));
  }

  // A round without a result is no other verdict.
  const by = Map.groupBy(results.filter((r) => r.verdict !== "no result"), (r) => `${r.scene} ${r.kit}`);
  const changing = [...by].filter(([, all]) => new Set(all.map((r) => r.verdict)).size > 1);
  if (changing.length) text.push("", "changes from run to run:", ...changing.map(([name, all]) => `  ${name}: ${all.map((r) => `${r.verdict} (${r.round})`).join(", ")}`));

  const thieves = results.filter((r) => r.stole);
  text.push("", `Took the front while it ran behind: ${thieves.length}${thieves.length ? ` (${thieves.map((r) => `${r.scene} ${r.kit}`).join(", ")})` : ""}`);
  const timed = results.filter((r) => r.ms !== undefined).sort((a, b) => a.ms! - b.ms!);
  const slowest = timed.at(-1);
  if (slowest) text.push(`Time per scene: median ${median(timed.map((r) => r.ms!))} ms, slowest ${Math.round(slowest.ms!)} ms (${slowest.scene} ${slowest.kit})`);
  return text.join("\n");
}
