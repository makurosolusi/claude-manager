import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostResult } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";
import { attachSession, type RunIO } from "./run.session.ts";

const USAGE = `Usage: claude-manager run [prompt...] [--separate] [--agent <name>] [--attach <id>]

Talk to a manager session that runs in the claude-manager host. It continues the manager pinned to this
directory unless --separate asks for a new one. Type follow-up messages and press Enter.
  Ctrl-C        interrupt the current turn
  Ctrl-C twice  detach (the manager keeps running; reattach with --attach <id>)
  --attach <id> attach to an existing manager instead of starting one`;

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
    options: { separate: { type: "boolean", default: false }, agent: { type: "string" }, attach: { type: "string" } },
    allowPositionals: true,
  });
  const prompt = positionals.join(" ").trim() || undefined;
  if (values.attach && (values.separate || values.agent)) throw new CliError(`--attach cannot be combined with --separate or --agent\n${USAGE}`);
  const io = deps.io ?? terminalIO();
  let id = values.attach;
  try {
    await (deps.ensure ?? ensureHost)({ allowStart: true });
    if (!id) {
      const startArgs = { cwd: deps.cwd ?? process.cwd(), ...(prompt ? { prompt } : {}), ...(values.agent ? { agent: values.agent } : {}), ...(values.separate ? { separate: true } : {}) };
      const m = await hostCall<HostResult<"start">>({ verb: "start", args: startArgs });
      id = m.id;
      io.err(`manager ${id.slice(0, 8)} (${m.status}) · Ctrl-C interrupts, twice detaches\n`);
    }
  } catch (err) {
    if (!(err instanceof HostDownError || err instanceof HostCallError)) throw err;
    io.err(`${err.message}\n`);
    return 1;
  }
  try {
    // A new manager already got the prompt through `start`; an attached one gets it as a message.
    return await attachSession(id, io, values.attach ? { prompt, busy: !!prompt } : { busy: !!prompt });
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
