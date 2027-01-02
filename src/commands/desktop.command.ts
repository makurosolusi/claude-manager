import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { liveApi } from "../control/control.call.ts";
import type { Api } from "../control/control.types.ts";
import { readClaim } from "../desktop/desktop.claim.ts";
import { OLD_DASHBOARD, withNeeds } from "../desktop/desktop.controls.ts";
import { badInput, BEHIND_ONLY } from "../desktop/desktop.gate.ts";
import { badGoal, JOB_AGAIN, JOB_MORE, JOB_RUNS, jobText } from "../desktop/desktop.job.words.ts";
import { lookText, runText, screenText } from "../desktop/desktop.look.ts";
import { parseSteps, readPlace } from "../desktop/desktop.steps.ts";
import { type Act, type ActResult, type Agent, type AgentCall, type Box, type Claim, type JobCall, type JobView, type Place, type Point, type Reason, type RunView, type ScreenView, type Snap, YES_MS } from "../desktop/desktop.types.ts";
import { heldText, refusalText, SCREEN_DATA_NOTE, timesText, unsureText } from "../desktop/desktop.words.ts";
import { whyProblem } from "../desktop/desktop.yes.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { readStdin, StdinTooLargeError } from "./hook.stdin.ts";

// `claude-manager desktop`: sends one call to the dashboard, which holds the rules. It never retries an action.

/** Try again later, like a paused browser session. */
export const LATER_EXIT = 75;
const LATER: ReadonlySet<Reason> = new Set(["permission", "locked", "busy", "paused", "asking", "away"]);
/** `wait` goes on while the refusal is one of these: they end by themselves. */
const WAITABLE: ReadonlySet<Reason> = new Set(["locked", "busy", "paused", "asking", "away"]);
/** `AWAY_POLL_MS`: a window that is back is used at once; the dashboard looks no more often than that. */
const POLL_MS = 2_000, AWAY_POLL_MS = 1_000, WAIT_DEFAULT = "10m";
const ID_SHOWN = 8;
/** One action may take the helper 9 s, after the connection and the proof of who it is. */
const CALL_TIMEOUT_MS = 20_000;
/** How long `job` waits before it says "still working", and how long the dashboard holds each answer about it. */
const JOB_WAIT_MS = 100_000, JOB_ANSWER_MS = 10_000;
const MB = 1024 * 1024, LIST_MAX_MB = 1, SVG_MAX_MB = 2;

const USAGE = `Usage: claude-manager desktop <verb> [args]

Use the mouse and keyboard of this Mac. The owner turns it on, watches, and is asked before anything risky.

  desktop job "<what to reach>" [--behind "<app>"] [--json]   A whole job, told in your words (also on stdin: job -); a Claude session does it and you get the result
  desktop job --more                      Go on waiting for your job, which works on without you, or read its result; --stop ends it
  desktop see [--behind "<app>"] [--no-image] [--json]   A window: its elements by number and name, and its picture's path
  desktop see --zoom 10,20,300,200 --snap <id>   That part of the picture (x,y,w,h) again, at full resolution
  desktop see --in "Settings"             The same of the window with that title, or of menubar, dock, desktop or notifications
  desktop see --screen [--no-image]       The whole screen: a picture of each display and the list of windows; --no-image: only the list, which is quicker
  desktop do 'click "Save"' [--behind "<app>"] [--snap <id>] [--json]   A list of steps in one call, the fast way: one per argument or line on stdin (also do -), at most 50
  desktop do --rest                       Go on with the step that stopped the last list (desktop picture: the last look's picture as one data: address)

  claude-manager desktop do <<'EOF'
  app "Contacts"
  click "Add"
  fill "First name" "Rina"
  click button "Done"
  wait "Rina"
  EOF

Steps: app, click, double, triple, right, middle, hover, fill, type, key (x5 or --for 2s), check, uncheck, click "Mic" --for 2s,
scroll "List" 0,300 (or to bottom, to "Name"), drag "Item" to "Folder" (--pause 1s; or "a" in desktop to "b" in "Letter", to window "Letter"), draw "<svg path>" in "Canvas",
draw @file.svg in "Canvas", wait "Name" --for 30s, wait gone "Name", wait 500ms, select "Notes" "Monday" (or "Dear" to "Regards"),
caret "Notes" before "Monday" (or after), pick "Files" "a.txt" "c.txt", set "Volume" 40% (or 7, 2026-12-31, 14:30), menu "File > Export > PDF…",
window "Title" front (or move 0,40, size 900x700, fill, left, right, min, full, close; without a title the window at work), file "~/Pictures/a.png" (answers the Open or Save window in front), read "Notes" (whole text; --from 20000 goes on), clear notifications (closes all of them, also with --behind; only when the owner asked for it or for notices your own work brought up; the answer says how many).
A step may end with its place: click "Save" in "Settings" (later steps stay there), or for this step only in menubar, dock, desktop or notifications.
A target is the whole name see shows, also with its kind (button "Save"), as the second one ("Save" #2) or by its
beginning ("Invoice…"; wait also without the …). An element number (12) or a pixel (300,200) needs --snap. End a pixel, a number without a name and Enter outside a plain text with what it leads to, in the words the owner is asked (what goes out and to whom, not the button): click 412,96 as "send: to Rina: 7 am works" (none, send, call, delete, pay, post, leave, accept or run).
A step counts as done once it went out; the look after the list shows what came of it. "sent; the program did not confirm it": do not send it again before you looked. After a step that opens a page or window, wait for a name only the new one shows.
--behind "<app>" works in the window of a running app without bringing it to the front: the owner keeps his mouse.
Use it whenever you can; only app, drag, draw, file, hover, double, triple, middle, --hold, --for (held), pixels, menubar, dock,
desktop, notifications, window front and window full need the front.
Web pages: use \`claude-manager browser\`; it is faster and leaves the owner's screen alone.

One action per call, in the window in front:
  desktop click <n> --snap <id> [--right] [--double]   (or drag <n> --to <n>)
  desktop scroll <n> --by 0,300 --snap <id>
  desktop type "<text>" --snap <id>   (or file "<path>": answer the Open or Save window in front)
  desktop key cmd+s --snap <id>   Press keys, such as enter, tab or cmd+s
  desktop wait [--timeout 90s]    Wait (10m unless you say) until the owner, another agent or a put-away window lets you go on
  desktop yes <id> --why "<why>"  Manager chats: answer the question with this id (printed with it) yourself when your step only closes a window or quits a program, as the owner asked
  desktop release [--close|--keep]  Give the Mac to the next agent; closes what you opened (--close: also in front or with text you typed, for a trial; --keep: nothing, the owner asked for it). Exit 1 while text you typed still waits for one of the two
<n> is an element of see, or --px x,y a pixel of the picture (also as --to x,y). --as "none: opens the panel" says what it leads to. --snap is the id that see printed.
Exit codes: 0 done or sent, 75 try later, 1 refused.`;

export interface DesktopIo {
  api(): Api;
  caller: Caller;
  out(text: string): void;
  err(text: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** The list of `do`; "" on a terminal. */
  stdin(): Promise<string>;
  /** Throws the sentence that is said about the step's line. */
  readSvg(path: string): string;
}

async function readList(): Promise<string> {
  if (process.stdin.isTTY) return "";
  try {
    return await readStdin(LIST_MAX_MB * MB);
  } catch (err) {
    if (err instanceof StdinTooLargeError) throw bad(`The list is larger than ${LIST_MAX_MB} MB. Nothing was done.`);
    throw err;
  }
}

export function readSvg(path: string): string {
  if (!/\.svg$/i.test(path)) throw new Error(`${path} is not an .svg file.`);
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`There is no file ${path}.`);
  if (stat.size > SVG_MAX_MB * MB) throw new Error(`${path} is larger than ${SVG_MAX_MB} MB.`);
  return readFileSync(path, "utf8");
}

const realIo = (): DesktopIo => ({
  api: () => liveApi(CALL_TIMEOUT_MS), caller: callerOf(), out: (t) => console.log(t), err: (t) => console.error(t), sleep: (ms) => Bun.sleep(ms), now: Date.now,
  stdin: readList, readSvg,
});

/** Who the dashboard sees; the owner's own shell has no agent id. */
export function agentOf(c: Caller): Agent {
  if (!c.agent) return { id: "owner-shell", name: "You" };
  const id = c.id ?? "unknown-agent";
  return { id, name: c.managerAgent ?? `agent ${id.slice(0, ID_SHOWN)}` };
}

const bad = (what: string) => new CliError(refusalText("bad-input", { what }), 1, "invalid");

/** "12" is an element number, "300,200" a pixel. */
function point(text: string, what: string): Point {
  if (/^\d+$/.test(text)) return { ref: Number(text) };
  const px = pair(text, what);
  return { px };
}
function pair(text: string, what: string): [number, number] {
  const parts = text.split(",");
  const [a, b] = parts.map((p) => (p.trim() ? Number(p) : NaN));
  if (parts.length !== 2 || !Number.isFinite(a) || !Number.isFinite(b)) throw bad(`${what} takes two numbers as x,y; got ${JSON.stringify(text.slice(0, 40))}.`);
  return [a!, b!];
}

const OPTIONS = {
  "no-image": { type: "boolean" }, snap: { type: "string" }, px: { type: "string" }, to: { type: "string" }, by: { type: "string" },
  right: { type: "boolean" }, double: { type: "boolean" }, timeout: { type: "string" },
  json: { type: "boolean" }, zoom: { type: "string" }, rest: { type: "boolean" },
  behind: { type: "string" }, in: { type: "string" }, screen: { type: "boolean" }, close: { type: "boolean" }, keep: { type: "boolean" }, as: { type: "string" }, why: { type: "string" },
  more: { type: "boolean" }, stop: { type: "boolean" },
} as const;
const ACT_VERBS = ["click", "drag", "scroll", "type", "key", "file"] as const;
type ActVerb = (typeof ACT_VERBS)[number];
const isActVerb = (verb: string | undefined): verb is ActVerb => (ACT_VERBS as readonly unknown[]).includes(verb);

function parse(args: string[]) {
  // `--by -3,0`: parseArgs would read a value that starts with "-" as a flag.
  const joined: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      joined.push(...args.slice(i));
      break;
    }
    if (args[i] === "--by" && /^-[\d.]/.test(args[i + 1] ?? "")) joined.push(`--by=${args[++i]}`);
    else joined.push(args[i]!);
  }
  try {
    return parseArgs({ args: joined, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    throw usageError("desktop", (err as Error).message.split(". ")[0]!, USAGE);
  }
}
type Parsed = ReturnType<typeof parse>;

/** The action of an act verb, checked before it is sent. */
function actOf(verb: ActVerb, { values, positionals }: Parsed): Act {
  const rest = positionals.slice(1);
  const snap = values.snap ?? "";
  const word = () => {
    if (rest.length > 1) throw bad(`${verb} takes one value; quote text that has spaces.`);
    return rest[0] ?? "";
  };
  let act: Act;
  if (verb === "type") act = { verb, snap, text: word() };
  else if (verb === "key") act = { verb, snap, keys: word() };
  else if (verb === "file") act = { verb, snap, path: word() };
  else {
    const given = values.px ?? word();
    if (values.px !== undefined && rest.length) throw bad("Give an element number or --px x,y, not both.");
    if (!given) throw bad("The target is missing: give an element number or --px x,y.");
    const at = values.px !== undefined ? { px: pair(values.px, "--px") } : point(given, "The target");
    if (verb === "click") act = { verb, snap, at, button: values.right ? "right" : "left", count: values.double ? 2 : 1 };
    else if (verb === "drag") act = { verb, snap, at, to: point(values.to ?? "", "--to") };
    else {
      const [dx, dy] = pair(values.by ?? "", "--by");
      act = { verb, snap, at, dx, dy };
    }
  }
  const wrong = badInput(act);
  if (wrong) throw bad(wrong);
  return act;
}

/** What the agent says it leads to. */
function claimOf({ as }: Parsed["values"]): { claim?: Claim } {
  if (as === undefined) return {};
  try {
    return { claim: readClaim(as) };
  } catch (err) {
    throw bad(`--${(err as Error).message}`);
  }
}

/** Which question a manager chat answers for the owner, and why. */
function yesOf({ values: { why }, positionals: [, ask, ...more] }: Parsed): { ask: string; why: string } {
  if (!ask?.trim() || more.length) throw usageError("desktop", 'yes takes the id of one question, as printed with it: desktop yes <question id> --why "<why>". Nothing was answered', USAGE);
  const wrong = whyProblem(why);
  if (wrong) throw usageError("desktop", `yes --why: ${wrong}. Nothing was answered`, USAGE);
  return { ask, why: why!.trim() };
}

/** The part of the picture that `see --zoom` asks for. */
function areaOf({ zoom, snap }: Parsed["values"]): { area?: { snap: string; px: Box } } {
  if (zoom === undefined) return {};
  if (!snap) throw usageError("desktop", "see --zoom needs --snap <id>, the look its pixels belong to", USAGE);
  const px = zoom.split(",").map((p) => (/^\d+(\.\d+)?$/.test(p.trim()) ? Number(p) : NaN));
  if (px.length !== 4 || !px.every(Number.isFinite) || !(px[2]! > 0 && px[3]! > 0)) throw bad("--zoom takes x,y,w,h in pixels of the picture, such as 10,20,300,200.");
  return { area: { snap, px: px as Box } };
}

/** What `see` asks for: the window at work, a part of its picture, another place or the whole screen. */
function lookCall(agent: Agent, { values }: Parsed): AgentCall {
  const { in: where, screen, behind, zoom, snap } = values;
  const image = !values["no-image"];
  if (screen) {
    if (where !== undefined || behind !== undefined || zoom !== undefined || snap !== undefined) throw bad("see --screen shows the whole screen and takes no --in, --behind, --zoom or --snap. Nothing was sent.");
    return { agent, do: "look", what: "screen", ...(image ? {} : { image }) };
  }
  const window = behind === undefined ? {} : { behind };
  if (where === undefined) return { agent, do: "see", image, ...areaOf(values), ...window };
  if (zoom !== undefined || snap !== undefined) throw bad("see --in makes a new look and takes no --zoom or --snap; for a part of it, use see --zoom with the id it prints. Nothing was sent.");
  let what: Place;
  try {
    what = readPlace(where);
  } catch (err) {
    throw bad(`--in: ${(err as Error).message} Nothing was sent.`);
  }
  if (behind !== undefined && what.at !== "window") throw bad(`${BEHIND_ONLY} Nothing was sent.`);
  return { agent, do: "look", what, image, ...window };
}

const seenDir = () => join(appDir(), "desktop", "seen");

/** The picture as a file only this user reads, one per agent and display so they don't pile up. */
function savePicture(agent: Agent, image: string, display?: number): string {
  const path = join(seenDir(), `${agent.id}${display === undefined ? "" : `.screen-${display}`}.jpg`);
  mkdirSync(seenDir(), { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  writeFileSync(path, Buffer.from(image, "base64"), { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

/** The look with the path of its picture in place of the picture. */
const saved = (snap: Snap, agent: Agent): Snap => (snap.image ? { ...snap, image: savePicture(agent, snap.image) } : snap);

/** The same for the whole screen. Pictures of an older look go, also of a display that is gone. */
function savedScreen(screen: ScreenView, agent: Agent, withImage: boolean): ScreenView {
  if (existsSync(seenDir())) for (const f of readdirSync(seenDir())) if (f.startsWith(`${agent.id}.screen-`)) rmSync(join(seenDir(), f), { force: true });
  return { ...screen, displays: screen.displays.map(({ image, ...d }, i) => (image && withImage ? { ...d, image: savePicture(agent, image, i + 1) } : d)) };
}

function printJson(value: unknown, io: DesktopIo): void {
  io.out(SCREEN_DATA_NOTE);
  io.out(JSON.stringify(value));
}

const printSnap = (snap: Snap, io: DesktopIo): void => io.out(lookText(snap, snap.image ?? null));

const noResult = (what: string) => new CliError(`${what} without a result. It is not known what was done; do not retry blindly.`, 1, "conflict");

async function send(api: Api, call: AgentCall | JobCall): Promise<ActResult> {
  const res = await api("POST", "/api/desktop/agent", call);
  const body = res.body as ActResult | null;
  if (res.status === 200 && body && typeof body === "object" && typeof body.ok === "boolean") return body;
  throw noResult(`desktop ${call.do}: the dashboard answered ${res.status}`);
}

type NotDone = Exclude<ActResult, { ok: true }>;
/** A window that only a step named does not come back by waiting. */
const isLater = (r: NotDone) => "held" in r || (LATER.has(r.refused) && !r.elsewhere);

/** Prints why it did not go and returns the exit code. */
function printRefusal(r: NotDone, io: DesktopIo): number {
  io.err("held" in r ? heldText(r.held) : r.message || refusalText(r.refused, { typed: r.typed, presses: r.presses }));
  return isLater(r) ? LATER_EXIT : 1;
}

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** Like `parseDuration` of the jobs, which counts in minutes, but with seconds, as in a list's steps. */
function timeoutMs(text: string): number {
  const m = /^(\d{1,5})([smhd])$/.exec(text.trim().toLowerCase());
  if (!m || Number(m[1]) < 1) throw new CliError(`--timeout expects a duration such as 90s or 5m; got ${JSON.stringify(text)}`);
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}

async function wait(agent: Agent, timeout: string, io: DesktopIo): Promise<number> {
  const end = io.now() + timeoutMs(timeout);
  const api = io.api();
  for (;;) {
    const r = await send(api, { agent, do: "wait" });
    if (r.ok) {
      io.out("Ready. Run the same command again, or look first with `desktop see` (add --behind for a window behind others).");
      return 0;
    }
    if (("refused" in r && !WAITABLE.has(r.refused)) || io.now() >= end) return printRefusal(r, io);
    await io.sleep("refused" in r && r.refused === "away" ? AWAY_POLL_MS : POLL_MS);
  }
}

/** Sends a list (or `rest`) once, then only asks how it goes on. Returns the whole run. */
async function follow(agent: Agent, first: AgentCall, io: DesktopIo): Promise<{ run: RunView } | { refused: NotDone }> {
  const api = io.api();
  const done: RunView["done"] = [];
  let call = first, last: RunView | undefined;
  // Counted from what is left: after a rest, `done` lacks the steps before it.
  const sayKnown = () => last && io.err(`${last.of - last.left.length} of ${last.of} steps are known to be done.`);
  try {
    for (;;) {
      const r = await send(api, call);
      if (!r.ok) {
        sayKnown();
        return { refused: r };
      }
      if (!r.run) throw noResult(`desktop ${call.do}: the dashboard answered`);
      done.push(...r.run.done);
      if (!r.run.more) return { run: { ...r.run, done } };
      last = r.run;
      call = { agent, do: "more", run: r.run.id, after: done.length };
    }
  } catch (err) {
    sayKnown();
    throw err;
  }
}

/** An older dashboard stumbles over `needs`, or counts it as step 51; the steps themselves were checked before they were sent. */
const tooOldFor = (call: AgentCall | JobCall, r: NotDone): boolean => {
  if (!("refused" in r) || r.refused !== "bad-input") return false;
  if (call.do === "look" || call.do === "yes" || call.do === "job" || call.do === "job-more" || call.do === "job-stop") return r.message.startsWith("do: expected ");
  if (call.do === "act") return r.message.startsWith("Unknown action: ");
  return call.do === "run" && call.steps[0]!.do === "needs" && /^(?:Line 1: Unknown step\.|A list has 1 to \d+ steps\.)/.test(r.message);
};
const ofAge = (call: AgentCall | JobCall, r: NotDone): NotDone => (tooOldFor(call, r) ? { ok: false, refused: "bad-input", message: OLD_DASHBOARD } : r);

async function doSteps(agent: Agent, { values, positionals }: Parsed, io: DesktopIo): Promise<number> {
  const words = positionals.slice(1);
  /** The steps as written, by line. */
  const lines = new Map<number, string>();
  let call: AgentCall = { agent, do: "rest" };
  if (values.rest) {
    if (words.length) throw usageError("desktop", "do --rest goes on with the last list and takes no steps", USAGE);
    if (values.behind !== undefined) throw usageError("desktop", "do --rest goes on in the window of the last list and takes no --behind", USAGE);
  } else {
    const isStdin = !words.length || words.includes("-");
    if (isStdin && words.length > 1) throw usageError("desktop", "do - reads the steps from stdin and takes no other steps", USAGE);
    const read = parseSteps(!isStdin ? words.join("\n") : await io.stdin(), { snap: values.snap, behind: values.behind, readSvg: io.readSvg });
    if (!read.ok) {
      io.err(`${read.line ? `Line ${read.line}: ` : ""}${read.error}${/[.!?]$/.test(read.error) ? "" : "."} Nothing was done.`);
      return 1;
    }
    for (const s of read.steps) lines.set(s.line, s.text);
    call = { agent, do: "run", steps: withNeeds(read.steps), ...(values.snap !== undefined && { snap: values.snap }), ...(values.behind !== undefined && { behind: values.behind }) };
  }
  const answer = await follow(agent, call, io);
  if ("refused" in answer) return printRefusal(ofAge(call, answer.refused), io);
  const { run } = answer;
  const snap = run.snap && saved(run.snap, agent);
  for (const l of run.left) lines.set(l.line, l.text);
  // A step that had begun leaves no rest to go on with, whatever stopped it.
  const later = !!run.stop && !("began" in run.stop.why && run.stop.why.began) && isLater(run.stop.why);
  if (values.json) printJson({ ...run, ...(snap && { snap }) }, io);
  else {
    io.out(runText(run, lines, later));
    if (snap) printSnap(snap, io);
  }
  if (!run.stop) return 0;
  return later ? LATER_EXIT : 1;
}

/** What `job` asks for: a new one, or the agent's own that is at work or just over. */
async function jobCall(agent: Agent, { values: { more, stop, behind }, positionals: [, ...words] }: Parsed, io: DesktopIo): Promise<JobCall> {
  if (more || stop) {
    if ((more && stop) || words.length || behind !== undefined) throw usageError("desktop", "job --more and job --stop are for the job you have; each stands alone", USAGE);
    return { agent, do: more ? "job-more" : "job-stop" };
  }
  const isStdin = !words.length || (words.length === 1 && words[0] === "-");
  const goal = (isStdin ? await io.stdin() : words.join(" ")).trim();
  const wrong = badGoal(goal);
  if (wrong) throw bad(wrong);
  return { agent, do: "job", goal, ...(behind === undefined ? {} : { behind }) };
}

/** Waits for a job's end, but not longer than an agent's own command may take: the job works on without it. */
async function job(agent: Agent, parsed: Parsed, io: DesktopIo): Promise<number> {
  const first = await jobCall(agent, parsed, io);
  const api = io.api(), until = io.now() + JOB_WAIT_MS;
  let call = first, view: JobView | undefined;
  do {
    let r: ActResult;
    try {
      r = await send(api, call);
    } catch (err) {
      if (view) io.err(`The job may be still working; go on with: ${JOB_MORE}`);
      throw err;
    }
    if (!r.ok) {
      const code = printRefusal(ofAge(call, r), io);
      // Its own running job (JOB_RUNS) says how to go on itself, and for a permission no wait helps.
      if (call.do === "job" && ("held" in r || (WAITABLE.has(r.refused) && !r.elsewhere && r.message !== JOB_RUNS))) io.err(JOB_AGAIN);
      return code;
    }
    if (!r.job) throw noResult(`desktop ${call.do}: the dashboard answered`);
    view = r.job;
    call = { agent, do: "job-more", job: view.id };
  } while (view.more && !view.news && first.do !== "job-stop" && io.now() + JOB_ANSWER_MS <= until);
  const { news: _news, ...shown } = view;
  const snap = shown.snap && saved(shown.snap, agent);
  if (parsed.values.json) printJson({ ...shown, ...(snap && { snap }) }, io);
  else io.out(jobText({ ...shown, ...(snap && { snap }) }, snap?.image ?? null));
  const { end } = shown;
  if (!end) return LATER_EXIT; // over, it is not one to go on with, whatever ended it
  return end.done || first.do === "job-stop" ? 0 : 1;
}

/** One line and nothing else: Claude Code shows it to the model as a picture. */
async function picture(agent: Agent, io: DesktopIo): Promise<number> {
  const api = io.api();
  for (;;) {
    const r = await send(api, { agent, do: "picture" });
    if (!r.ok) return printRefusal(r, io);
    if (r.run?.more) continue; // its own list still runs; the dashboard holds each answer for up to 10 s
    if (!r.snap?.image) {
      io.err("There is no picture yet. Run `desktop see` first.");
      return 1;
    }
    io.out(`data:image/jpeg;base64,${r.snap.image}`);
    return 0;
  }
}

export async function runDesktop(args: string[], io: DesktopIo): Promise<number> {
  const parsed = parse(args);
  const verb = parsed.positionals[0];
  const agent = agentOf(io.caller);
  if (parsed.values.behind !== undefined && verb !== "do" && verb !== "see" && verb !== "job") throw usageError("desktop", "--behind works with see, do and job only", USAGE);
  if ((parsed.values.more || parsed.values.stop) && verb !== "job") throw usageError("desktop", "--more and --stop work with job only", USAGE);
  if ((parsed.values.in !== undefined || parsed.values.screen) && verb !== "see") throw usageError("desktop", "--in and --screen work with see only; a step names its place itself, as in 'click \"Save\" in \"Settings\"'", USAGE);
  if (parsed.values.close && verb !== "release") throw usageError("desktop", "--close works with release only", USAGE);
  if (parsed.values.keep && verb !== "release") throw usageError("desktop", "--keep works with release only", USAGE);
  if (parsed.values.keep && parsed.values.close) throw usageError("desktop", "--keep and --close do not go together: --close for a trial, --keep for what the owner asked for", USAGE);
  if (parsed.values.as !== undefined && !isActVerb(verb)) throw usageError("desktop", "--as works with a single action only; a step says it itself, as in 'key enter as \"none: opens the first result\"'", USAGE);
  if (parsed.values.why !== undefined && verb !== "yes") throw usageError("desktop", "--why works with yes only", USAGE);
  if (verb === "wait") return wait(agent, parsed.values.timeout ?? WAIT_DEFAULT, io);
  if (verb === "do") return doSteps(agent, parsed, io);
  if (verb === "job") return job(agent, parsed, io);
  if (verb === "picture") return picture(agent, io);
  let call: AgentCall;
  if (verb === "see") call = lookCall(agent, parsed);
  else if (verb === "release") call = { agent, do: "release", ...(parsed.values.close ? { close: true } : {}), ...(parsed.values.keep ? { keep: true } : {}) };
  else if (verb === "yes") call = { agent, do: "yes", ...yesOf(parsed) };
  else if (isActVerb(verb)) call = { agent, do: "act", act: actOf(verb, parsed), ...claimOf(parsed.values) };
  else throw usageError("desktop", verb ? `unknown verb ${JSON.stringify(verb.slice(0, 40))}` : "which verb?", USAGE);
  const r = await send(io.api(), call);
  if (!r.ok) return printRefusal(ofAge(call, r), io);
  if (r.answered) {
    io.out(`Answered Yes to "${r.answered}" for the owner; your reason is in the decision log. Now give the same step again, or \`desktop do --rest\`. The Yes counts for this one step and only for ${YES_MS / UNIT_MS.m} minutes.`);
    return 0;
  }
  if (r.screen) {
    const screen = savedScreen(r.screen, agent, !parsed.values["no-image"]);
    if (parsed.values.json) printJson(screen, io);
    else io.out(screenText(screen));
    return 0;
  }
  const { snap, typed, presses, unconfirmed } = r;
  const unsure = unsureText(r);
  const typing = typed !== undefined ? `: ${typed} characters typed` : presses !== undefined ? `: pressed ${timesText(presses)}` : "";
  if (verb === "release") {
    io.out([...(r.undecided ? [] : ["Released."]), ...(r.tidied ?? [])].join("\n")); // undecided: its first line says so itself
    return r.undecided ? 1 : 0;
  }
  if (snap && parsed.values.json) printJson({ ...saved(snap, agent), ...(unconfirmed && { unconfirmed }) }, io);
  else {
    if (r.asks) io.out(`Sent; ${r.asks}.`);
    else if (unsure) io.out(`Sent${typing}; ${unsure}.`);
    else if (!snap) io.out(typing ? `Done${typing}.` : "Done.");
    if (snap) printSnap(saved(snap, agent), io);
  }
  return 0;
}

export const desktopCommand: Command = {
  name: "desktop",
  summary: "Use this Mac's mouse and keyboard; the owner is asked before anything risky",
  usage: USAGE,
  run: (args) => (args.length ? runDesktop(args, realIo()) : (console.log(USAGE), 0)),
};
