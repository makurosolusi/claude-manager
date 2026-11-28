import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostResult } from "../host/host.types.ts";
import { type AttachIO, terminalIO } from "./attach.io.ts";
import { call, view } from "./attach.view.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager attach <id> [--switch] [--take]

Attach this terminal to a manager running in terminal mode. Ctrl-] detaches (the manager keeps running).
  --switch  switch a chat-mode manager to terminal mode without asking
  --take    take the keyboard even when another device holds it`;

export interface AttachDeps {
  ensure?: typeof ensureHost;
  io?: AttachIO;
}

/** Runs `attach`: checks the host and the mode, then streams. Returns the exit code. */
export async function attachManager(args: string[], deps: AttachDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { switch: { type: "boolean", default: false }, take: { type: "boolean", default: false } }, allowPositionals: true });
  const id = positionals[0];
  if (!id || positionals.length > 1) throw new CliError(`attach takes exactly one manager id\n${USAGE}`);
  const io = deps.io ?? terminalIO();
  try {
    await (deps.ensure ?? ensureHost)({ allowStart: true, explicit: true });
    const { manager } = await hostCall<HostResult<"status">>({ verb: "status", args: { managerId: id } });
    if (manager.mode === "chat") {
      if (!values.switch) {
        if (!io.canAsk) return io.err(`manager ${id} runs in chat mode; switch it with: claude-manager attach ${id} --switch\n`), 1;
        const reply = (await io.ask("Switch to terminal mode? [y/N] ")).trim().toLowerCase();
        if (reply !== "y" && reply !== "yes") return io.err("not switched\n"), 1;
      }
      await call("mode", { managerId: id, mode: "terminal" });
    }
    return await view(id, io, values.take);
  } catch (err) {
    if (!(err instanceof HostDownError || err instanceof HostCallError)) throw err;
    io.err(`cannot attach to manager ${id}: ${err.message}\n`);
    return 1;
  } finally {
    io.close?.();
  }
}

export const attachCommand: Command = {
  name: "attach",
  summary: "Attach this terminal to a manager running in terminal mode (Ctrl-] detaches)",
  usage: USAGE,
  run: (args) => attachManager(args),
};
