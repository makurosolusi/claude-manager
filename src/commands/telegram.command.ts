import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { TelegramPhotoVerbs } from "../telegram/telegram.verbs.types.ts";
import { sendAnswer, TO_CENTRAL, type SendResult } from "../telegram/telegram.send.answer.ts";
import type { Command } from "./command.types.ts";

// `claude-manager telegram send|photo|video`: the main manager session sends the owner a text, a screenshot or a video. Everything else
// about Telegram (token, pairing, settings) is the owner's, on the dashboard; the policy hook denies workers these commands.

const USAGE = `Usage: claude-manager telegram send --text <text> [--json]
       claude-manager telegram photo <path> [--caption <text>] [--json]
       claude-manager telegram video <path> [--caption <text>] [--json]

send: a short text to the owner's linked Telegram, e.g. a test or a result. It goes out headed "machine · project",
secrets in it are masked; at most 20 an hour, the same text once per 10 minutes. When Telegram is not linked it says
what the owner does next (Settings › Telegram) and sends nothing.
photo: a screenshot (png, jpg or webp) saved in ~/.claude-manager/screenshots (made on demand), the browser's shots
folder or a project folder; no setup needed. It arrives as the picture itself; only if the owner chose Ask me first does the owner tap Send first. The caption is masked for secrets before it leaves.
video: a screen recording (mp4 or webm, e.g. from \`claude-manager browser record\`) or an animation (gif or webp) of up to 50 MB, from the same folders as a photo,
sent as a video (a gif or webp as an animation) and held for the owner's Send like a photo when the owner chose Ask me first. The caption is masked for secrets too.
Run these from the main manager chat; workers may not.

Examples:
  claude-manager telegram send --text "Test: the connection works"
  claude-manager telegram photo shots/login.png --caption "login page"
  claude-manager telegram video shots/signup.webm --caption "the sign-up flow"`;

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
  const { values: v, positionals: [verb, path, ...extra] } = parseArgs({ args, options: { caption: { type: "string" }, text: { type: "string" }, json: { type: "boolean", default: false } }, allowPositionals: true });
  if (verb !== "photo" && verb !== "video" && verb !== "send") throw new CliError(`unknown telegram subcommand "${verb}"; the owner sets Telegram up in Settings › Telegram\n${USAGE}`);
  const managerId = (d.caller ?? callerOf()).id;
  if (!managerId) throw new CliError(`telegram ${verb}: run it from a manager chat (it sends as that manager)`);
  const call = d.call ?? ((req: HostCall) => hostCall(req));
  if (verb === "send") {
    if (!v.text?.trim() || path) throw new CliError(`telegram send: give the text as --text "<text>"\n${USAGE}`);
    const r = (await call({ verb: "telegram.send", args: { managerId, text: v.text, cwd: d.cwd ?? process.cwd() } })) as SendResult;
    out(v.json ? JSON.stringify(r) : sendAnswer(r, v.text));
    return 0;
  }
  if (!path || extra.length) throw new CliError(`telegram ${verb}: give one ${verb === "video" ? "video" : "image"} path\n${USAGE}`);
  const args_ = { managerId, path: resolve(d.cwd ?? process.cwd(), path), ...(v.caption ? { caption: v.caption } : {}) };
  const r = (await call({ verb: verb === "video" ? "telegram.video" : "telegram.photo", args: args_ })) as PhotoResult;
  out(v.json ? JSON.stringify(r) : r.status === "sent" ? `Sent to the owner as a ${r.as}.` : r.status === "to-central" ? TO_CENTRAL : `The owner was asked to tap Send (valid until ${r.expiresAt}).`);
  return 0;
}

export const telegramCommand: Command = {
  name: "telegram",
  summary: "Send the owner a text, a screenshot or a video on Telegram (main manager chat only)",
  usage: USAGE,
  run: (args) => runTelegram(args),
};
