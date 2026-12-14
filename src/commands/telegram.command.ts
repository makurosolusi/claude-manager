import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { TelegramPhotoVerbs } from "../telegram/telegram.verbs.types.ts";
import type { Command } from "./command.types.ts";

// `claude-manager telegram photo`: the main manager session sends the owner a screenshot. Everything else about Telegram
// (token, pairing, settings) is the owner's, on the dashboard; the policy hook denies workers this command.

const USAGE = `Usage: claude-manager telegram photo <path> [--caption <text>] [--json]

Sends the owner a screenshot (png, jpg or webp) on Telegram, from a screenshot folder the owner allowed in
Settings › Telegram. Run it from the main manager chat; workers may not. In ask mode the owner taps Send first.
The caption is masked for secrets before it leaves.`;

type PhotoResult = TelegramPhotoVerbs["telegram.photo"]["result"];

export interface TelegramCommandDeps {
  caller?: Caller;
  call?: (req: HostCall) => Promise<unknown>;
  cwd?: string;
  out?: (line: string) => void;
}

/** Runs `telegram <args>`; returns the exit code. */
export async function runTelegram(args: string[], d: TelegramCommandDeps = {}): Promise<number> {
  const out = d.out ?? console.log;
  if (!args.length || args[0] === "help" || args[0] === "--help") return out(USAGE), 0;
  const { values: v, positionals: [verb, path, ...extra] } = parseArgs({ args, options: { caption: { type: "string" }, json: { type: "boolean", default: false } }, allowPositionals: true });
  if (verb !== "photo") throw new CliError(`unknown telegram subcommand "${verb}"; the owner sets Telegram up in Settings › Telegram\n${USAGE}`);
  if (!path || extra.length) throw new CliError(`telegram photo: give one image path\n${USAGE}`);
  const managerId = (d.caller ?? callerOf()).id;
  if (!managerId) throw new CliError("telegram photo: run it from a manager chat (it sends as that manager)");
  const call = d.call ?? ((req: HostCall) => hostCall(req));
  const args_ = { managerId, path: resolve(d.cwd ?? process.cwd(), path), ...(v.caption ? { caption: v.caption } : {}) };
  const r = (await call({ verb: "telegram.photo", args: args_ })) as PhotoResult;
  out(v.json ? JSON.stringify(r) : r.status === "sent" ? `Sent to the owner as a ${r.as}.` : `The owner was asked to tap Send (valid until ${r.expiresAt}).`);
  return 0;
}

export const telegramCommand: Command = {
  name: "telegram",
  summary: "Send the owner a screenshot on Telegram (main manager chat only)",
  usage: USAGE,
  run: (args) => runTelegram(args),
};
