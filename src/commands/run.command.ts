import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { callerOf } from "../control/control.caller.ts";
import { resolveStartAgent } from "../host/manager.spawn.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostResult } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";
import { attachSession, type RunIO } from "./run.session.ts";

const USAGE = `Usage: claude-manager run [prompt...] [--separate] [--agent <name> | --division <id>] [--attach <id>]

Talk to a manager session that runs in the claude-manager host. It continues the manager pinned to this
directory unless --separate asks for a new one. Type follow-up messages and press Enter.
  Ctrl-C        interrupt the current turn
  Ctrl-C twice  detach (the manager keeps running; reattach with --attach <id>)
  --attach <id> attach to an existing manager instead of starting one
  --division <id> start the manager of a division (agent <id>-manager); without it the project's default division applies`;

/** Conventional exit code for a process ended by Ctrl-C (128 + SIGINT). */
const EXIT_SIGINT = 130;

/** Seams for tests: the host check and the terminal. */
export interface RunDeps {
  ensure?: typeof ensureHost;
  io?: RunIO;
  cwd?: string;
}

/** Real terminal: plain readline on stdin, text on stdout, notes on stderr. */
function terminalIO(): RunIO {
  const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY === true });
  return {
    tty: process.stdout.isTTY === true,
    canAsk: process.stdin.isTTY === true && process.stdout.isTTY === true,
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
    ask: (q) => new Promise((resolve) => rl.question(q, resolve)),
    onLine(fn, onEnd) {
      rl.on("line", fn);
      rl.on("close", onEnd);
    },
    onSigint(fn) {
      rl.on("SIGINT", fn);
      process.on("SIGINT", fn);
    },
    close: () => rl.close(),
  };
}

/** Starts (or continues) a manager, or attaches to one, and streams it until detach. Returns the exit code. */
export async function runManager(args: string[], deps: RunDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: { separate: { type: "boolean", default: false }, agent: { type: "string" }, division: { type: "string" }, attach: { type: "string" } },
    allowPositionals: true,
  });
  const prompt = positionals.join(" ").trim() || undefined;
  if (values.attach && (values.separate || values.agent || values.division)) throw new CliError(`--attach cannot be combined with --separate, --agent or --division\n${USAGE}`);
  const io = deps.io ?? terminalIO();
  let id = values.attach;
  let aborted = false;
  let abort = () => {};
  const interrupted = new Promise<"aborted">((resolve) => (abort = () => resolve("aborted")));
  // Installed before the host check so a Ctrl-C during startup aborts instead of leaving a half started manager.
  io.onSigint(() => {
    aborted = true;
    abort();
  });
  const startup = async () => {
    await (deps.ensure ?? ensureHost)({ allowStart: true, explicit: true });
    if (id || aborted) return;
    const cwd = deps.cwd ?? process.cwd();
    const agent = resolveStartAgent(await loadConfig(), { agent: values.agent, division: values.division, cwd });
    const startArgs = { cwd, ...(prompt ? { prompt } : {}), ...(agent ? { agent } : {}), ...(values.separate ? { separate: true } : {}), owner: !callerOf().agent };
    const m = await hostCall<HostResult<"start">>({ verb: "start", args: startArgs });
    id = m.id;
    if (m.note) io.err(`${m.note}\n`);
    io.err(`manager ${id.slice(0, 8)} (${m.status}) · Ctrl-C interrupts, twice detaches\n`);
  };
  try {
    const phase = await Promise.race([startup().then(() => "ready" as const), interrupted]);
    if (phase === "aborted" || aborted) {
      io.err("interrupted during startup\n");
      if (id && !values.attach) io.out(`manager started; reattach with claude-manager run --attach ${id}\n`);
      io.close?.();
      return EXIT_SIGINT;
    }
  } catch (err) {
    io.close?.();
    if (!(err instanceof HostDownError || err instanceof HostCallError)) throw err;
    io.err(`${err.message}\n`);
    return 1;
  }
  try {
    // A new manager already got the prompt through `start`; an attached one gets it as a message.
    return await attachSession(id!, io, values.attach ? { prompt, busy: !!prompt } : { busy: !!prompt });
  } finally {
    io.close?.(); // releases stdin so the process can exit after a detach
  }
}

export const runCommand: Command = {
  name: "run",
  summary: "Chat with a manager session from the terminal (start, continue or attach)",
  usage: USAGE,
  run: (args) => runManager(args),
};
