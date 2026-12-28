import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { liveApi } from "../control/control.call.ts";
import type { Api } from "../control/control.types.ts";
import { badInput } from "../desktop/desktop.gate.ts";
import type { Act, ActResult, Agent, AgentCall, Point, Reason, Snap } from "../desktop/desktop.types.ts";
import { heldText, refusalText, SCREEN_DATA_NOTE } from "../desktop/desktop.words.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { parseDuration } from "./job.format.ts";

// `claude-manager desktop`: sends one call to the dashboard, which holds the rules. It never retries an action.

/** Try again later, like a paused browser session. */
export const LATER_EXIT = 75;
const LATER: ReadonlySet<Reason> = new Set(["permission", "locked", "busy", "paused", "asking"]);
/** `wait` goes on while the refusal is one of these: they end by themselves. */
const WAITABLE: ReadonlySet<Reason> = new Set(["locked", "busy", "paused", "asking"]);
const POLL_MS = 2_000, MIN_MS = 60_000, WAIT_DEFAULT = "10m";
const ID_SHOWN = 8;
/** One action may take the helper 9 s, after the connection and the proof of who it is. */
const CALL_TIMEOUT_MS = 20_000;

const USAGE = `Usage: claude-manager desktop <verb> [args]

Use the mouse and keyboard of this Mac. The owner turns it on, watches, and is asked before anything risky.

  desktop see [--no-image]        The front window as JSON (elements with ref numbers) and its picture's path
  desktop click <n> --snap <id> [--right] [--double]
  desktop drag <n> --to <n> --snap <id>
  desktop scroll <n> --by 0,300 --snap <id>
  desktop type "<text>" --snap <id>
  desktop key cmd+s --snap <id>   Press keys, such as enter, tab or cmd+s
  desktop wait [--timeout 10m]    Wait while the owner is asked or has the mouse, or another agent works
  desktop release                 Give the Mac to the next agent

<n> is an element of see; instead of it, --px x,y is a pixel of the picture (also as --to x,y).
--snap is the id that see printed.
Exit codes: 0 done, 75 try later, 1 refused.`;

export interface DesktopIo {
  api(): Api;
  caller: Caller;
  out(text: string): void;
  err(text: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const realIo = (): DesktopIo => ({
  api: () => liveApi(CALL_TIMEOUT_MS), caller: callerOf(), out: (t) => console.log(t), err: (t) => console.error(t), sleep: (ms) => Bun.sleep(ms), now: Date.now,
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
} as const;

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
function actOf(verb: Act["verb"], { values, positionals }: Parsed): Act {
  const rest = positionals.slice(1);
  const snap = values.snap ?? "";
  const word = () => {
    if (rest.length > 1) throw bad(`${verb} takes one value; quote text that has spaces.`);
    return rest[0] ?? "";
  };
  let act: Act;
  if (verb === "type") act = { verb, snap, text: word() };
  else if (verb === "key") act = { verb, snap, keys: word() };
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

/** The picture as a file only this user reads, one per agent so they don't pile up. */
function savePicture(agent: Agent, image: string): string {
  const dir = join(appDir(), "desktop", "seen");
  const path = join(dir, `${agent.id}.jpg`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  writeFileSync(path, Buffer.from(image, "base64"), { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

function printSnap(snap: Snap, agent: Agent, io: DesktopIo): void {
  io.out(SCREEN_DATA_NOTE);
  io.out(JSON.stringify(snap.image ? { ...snap, image: savePicture(agent, snap.image) } : snap));
}

async function send(api: Api, call: AgentCall): Promise<ActResult> {
  const res = await api("POST", "/api/desktop/agent", call);
  const body = res.body as ActResult | null;
  if (res.status === 200 && body && typeof body === "object" && typeof body.ok === "boolean") return body;
  throw new CliError(`desktop ${call.do}: the dashboard answered ${res.status} without a result. Nothing is known to be done; do not retry blindly.`, 1, "conflict");
}

/** Prints why it did not go and returns the exit code. */
function printRefusal(r: Exclude<ActResult, { ok: true }>, io: DesktopIo): number {
  if ("held" in r) {
    io.err(heldText(r.held));
    return LATER_EXIT;
  }
  io.err(r.message || refusalText(r.refused, { typed: r.typed }));
  return LATER.has(r.refused) ? LATER_EXIT : 1;
}

async function wait(agent: Agent, timeout: string, io: DesktopIo): Promise<number> {
  const end = io.now() + parseDuration(timeout, "--timeout") * MIN_MS;
  const api = io.api();
  for (;;) {
    const r = await send(api, { agent, do: "wait" });
    if (r.ok) {
      io.out("Ready. Run `desktop see`, or the same command again.");
      return 0;
    }
    if (("refused" in r && !WAITABLE.has(r.refused)) || io.now() >= end) return printRefusal(r, io);
    await io.sleep(POLL_MS);
  }
}

export async function runDesktop(args: string[], io: DesktopIo): Promise<number> {
  const parsed = parse(args);
  const verb = parsed.positionals[0];
  const agent = agentOf(io.caller);
  if (verb === "wait") return wait(agent, parsed.values.timeout ?? WAIT_DEFAULT, io);
  let call: AgentCall;
  if (verb === "see") call = { agent, do: "see", image: !parsed.values["no-image"] };
  else if (verb === "release") call = { agent, do: "release" };
  else if (verb === "click" || verb === "drag" || verb === "scroll" || verb === "type" || verb === "key") call = { agent, do: "act", act: actOf(verb, parsed) };
  else throw usageError("desktop", verb ? `unknown verb ${JSON.stringify(verb.slice(0, 40))}` : "which verb?", USAGE);
  const r = await send(io.api(), call);
  if (!r.ok) return printRefusal(r, io);
  if (verb === "release") io.out("Released.");
  else if (r.snap) printSnap(r.snap, agent, io);
  else io.out(r.typed === undefined ? "Done." : `Done: ${r.typed} characters typed.`);
  return 0;
}

export const desktopCommand: Command = {
  name: "desktop",
  summary: "Use this Mac's mouse and keyboard; the owner is asked before anything risky",
  usage: USAGE,
  run: (args) => (args.length ? runDesktop(args, realIo()) : (console.log(USAGE), 0)),
};
