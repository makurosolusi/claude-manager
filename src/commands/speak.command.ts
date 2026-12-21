import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import { repliesLine, samplesLine, speakLine } from "../mcp/mcp.voice.ts";
import type { RepliesState, SamplesResult, SpeakResult } from "../voice/voice.types.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager speak <text>
       claude-manager speak --replies on|off
       claude-manager speak --samples [--match <text>]
       claude-manager speak --use <voice>

Speech the owner asked for, from a manager. Works only while he wrote to that manager in the last 15 minutes; it plays
where he talks to it (his dashboard tab or this computer, or a Telegram voice note).
  <text>             read aloud now (at most 1000 characters, one every 5 s)
  --replies on|off   speak this conversation's replies, or stop
  --samples          play the voices one after another, each saying its number (one call per 30 s)
  --match <text>     only the gender his words name ("perempuan", "male")
  --use <voice>      keep the voice he picked (its id, e.g. F2) as the manager voice

Examples:
  claude-manager speak "Tes selesai, semua lulus"
  claude-manager speak --replies on
  claude-manager speak --samples --match perempuan
  claude-manager speak --use F2`;

/** Seams for tests: the host, the environment and the output. */
export interface SpeakDeps {
  call?: (req: HostCall) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  out?: (text: string) => void;
}

export async function runSpeak(args: string[], d: SpeakDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { replies: { type: "string" }, samples: { type: "boolean" }, match: { type: "string" }, use: { type: "string" } }, allowPositionals: true });
  const text = positionals.join(" ").trim();
  const modes = [!!text, values.replies !== undefined, !!values.samples, values.use !== undefined].filter(Boolean).length;
  if (modes !== 1) throw new CliError(`give exactly one of <text>, --replies, --samples or --use\n${USAGE}`, 2);
  if (values.replies !== undefined && values.replies !== "on" && values.replies !== "off") throw new CliError("--replies is on or off", 2);
  if (values.match !== undefined && !values.samples) throw new CliError("--match goes with --samples", 2);
  const managerId = (d.env ?? process.env)[HOST_SESSION_ENV];
  if (!managerId) throw new CliError("speak runs only inside a manager the host started (it speaks where the owner talks to that manager)", 1, "conflict");
  const call = d.call ?? hostCall;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  if (values.replies !== undefined) {
    out(`${repliesLine((await call({ verb: "voice.replies", args: { managerId, on: values.replies === "on", by: "manager" } })) as RepliesState, managerId)}\n`);
    return 0;
  }
  if (values.use !== undefined) {
    const r = (await call({ verb: "voice.use", args: { managerId, voice: values.use.trim() } })) as { voice: string };
    out(`The manager voice is now ${r.voice}.\n`);
    return 0;
  }
  if (values.samples) {
    const r = (await call({ verb: "voice.samples", args: { managerId, ...(values.match ? { match: values.match } : {}) } })) as SamplesResult;
    out(`${samplesLine(r)}\n`);
    return r.samples.length ? 0 : 1;
  }
  const r = (await call({ verb: "voice.speak", args: { managerId, text } })) as SpeakResult;
  out(`${speakLine(r)}\n`);
  return r.spoken ? 0 : 1;
}

export const speakCommand: Command = {
  name: "speak",
  summary: "Say something aloud to the owner, or switch voice replies, on his request",
  usage: USAGE,
  run: (args) => runSpeak(args),
};
