import { HostCallError } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { RepliesState, SamplesResult, SpeakResult } from "../voice/voice.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// Speech the owner asks for (T-730): `speak` reads text aloud now or switches voice replies, `voice_samples` plays numbered
// voices, `voice_use` keeps the one he picks. The host allows each only while he wrote to this manager in the last 15 minutes.

export interface VoiceToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const PLACE: Record<NonNullable<SpeakResult["where"]>, string> = { browser: "his dashboard tab", computer: "this computer", telegram: "Telegram as a voice note" };

/** One line for a `voice.speak` answer. */
export const speakLine = (r: SpeakResult): string => (r.spoken ? `Spoken on ${PLACE[r.where!]}.` : `Not spoken: ${r.why ?? "it did not play"}.`);

/** One line for a `voice.replies` answer, as seen from `managerId`. */
export function repliesLine(s: RepliesState, managerId: string): string {
  const onOff = (on: boolean) => (on ? "on" : "off");
  const line = `Voice replies: dashboard ${onOff(!!s.web[managerId]?.on)} (in Telegram a voice note gets a spoken answer).`;
  return s.ready ? line : `${line} Not ready: ${s.why ?? "the speech server is not set up"}.`;
}

/** One line for a `voice.samples` answer. */
export function samplesLine(r: SamplesResult): string {
  if (!r.samples.length) return `No samples played: ${r.why ?? "none"}.`;
  const list = r.samples.map((v) => `${v.n} = ${v.id}${v.gender ? ` (${v.gender})` : ""}${v.description ? `, ${v.description}` : ""}`).join("; ");
  return `Played on ${PLACE[r.where!]}: ${list}. Ask him which number he likes, then voice_use with its id.`;
}

/** Runs one host verb; a refusal or a down host comes back as the tool error text. */
async function ask<T>(d: VoiceToolDeps, req: HostCall, what: string): Promise<{ ok: T } | { error: string }> {
  try {
    return { ok: (await d.call(req)) as T };
  } catch (err) {
    if (err instanceof HostCallError) return { error: `${what}: ${err.message}` };
    return { error: `${what}: claude-manager host is not reachable (${reasonOf(err)})` };
  }
}

function speakTool(d: VoiceToolDeps): McpTool {
  return {
    name: "speak",
    description:
      "Only when the owner asks you to say something aloud or to answer by voice. text is read aloud now where he talks to you (in Telegram it is sent as a voice note). " +
      "When he sent a voice note himself, your answer is already spoken: don't also call speak. " +
      "replies on|off switches spoken replies for this dashboard conversation (use it when he asks in words the app did not catch). Works only while he wrote to you in the last 15 minutes; at most one speak every 5 s, 1000 characters.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", maxLength: 1000, description: "what to say aloud" },
        replies: { enum: ["on", "off"], description: "turn spoken replies on or off for this conversation" },
      },
    },
    async handler(args) {
      const text = typeof args.text === "string" && args.text.trim() ? args.text.trim() : undefined;
      const replies = args.replies === "on" || args.replies === "off" ? args.replies : undefined;
      if (args.replies !== undefined && !replies) return toolError("replies is on or off.");
      if (!text && !replies) return toolError("Give text to speak, or replies on|off.");
      const lines: string[] = [];
      if (replies) {
        const r = await ask<RepliesState>(d, { verb: "voice.replies", args: { managerId: d.managerId, on: replies === "on", by: "manager" } }, "Voice replies not switched");
        if ("error" in r) return toolError(r.error);
        lines.push(repliesLine(r.ok, d.managerId));
      }
      if (text) {
        const r = await ask<SpeakResult>(d, { verb: "voice.speak", args: { managerId: d.managerId, text } }, "Not spoken");
        if ("error" in r) return toolError([...lines, r.error].join("\n"));
        lines.push(speakLine(r.ok));
      }
      return toolOk(lines.join("\n"));
    },
  };
}

function samplesTool(d: VoiceToolDeps): McpTool {
  return {
    name: "voice_samples",
    description:
      "When the owner asks to hear the voices (\"contoh suara\"): plays numbered samples one after another where he talks to you. match names a gender (\"perempuan\", \"male\"); other words pick nothing. " +
      "Only while he wrote to you in the last 15 minutes; one call per 30 s.",
    inputSchema: { type: "object", properties: { match: { type: "string", maxLength: 200, description: "his words, e.g. suara perempuan" } } },
    async handler(args) {
      const match = typeof args.match === "string" && args.match.trim() ? args.match.trim() : undefined;
      const r = await ask<SamplesResult>(d, { verb: "voice.samples", args: { managerId: d.managerId, ...(match ? { match } : {}) } }, "No samples played");
      return "error" in r ? toolError(r.error) : r.ok.samples.length ? toolOk(samplesLine(r.ok)) : toolError(samplesLine(r.ok));
    },
  };
}

function useTool(d: VoiceToolDeps): McpTool {
  return {
    name: "voice_use",
    description: "Keeps the voice the owner picked (its id from voice_samples, e.g. F2) as the manager voice. Only while he wrote to you in the last 15 minutes.",
    inputSchema: { type: "object", properties: { voice: { type: "string", maxLength: 64, description: "voice id, e.g. F2" } }, required: ["voice"] },
    async handler(args) {
      const voice = typeof args.voice === "string" ? args.voice.trim() : "";
      if (!voice) return toolError("Give the voice id, e.g. F2.");
      const r = await ask<{ voice: string }>(d, { verb: "voice.use", args: { managerId: d.managerId, voice } }, "Voice not changed");
      return "error" in r ? toolError(r.error) : toolOk(`The manager voice is now ${r.ok.voice}.`);
    },
  };
}

export const voiceTools = (d: VoiceToolDeps): McpTool[] => [speakTool(d), samplesTool(d), useTool(d)];
