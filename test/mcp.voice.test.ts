import { describe, expect, test } from "bun:test";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { voiceTools } from "../src/mcp/mcp.voice.ts";
import type { RepliesState } from "../src/voice/voice.types.ts";

// The speak, voice_samples and voice_use tools: the host verbs they call and what the manager reads back.

const STATE: RepliesState = { web: { m1: { on: true, at: 1, by: "manager" } }, ready: true, why: null };

function setup(answer: (req: HostCall) => unknown) {
  const sent: HostCall[] = [];
  const tools = voiceTools({ managerId: "m1", call: async (req) => (sent.push(req), answer(req)) });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.find((t) => t.name === name)!.handler(args);
    return { error: r.isError === true, text: r.content[0]!.text };
  };
  return { sent, call };
}

describe("voice tools", () => {
  test("speak reads text aloud through voice.speak for this manager and says where", async () => {
    const s = setup(() => ({ spoken: true, where: "browser" }));
    expect(await s.call("speak", { text: " Tes selesai " })).toEqual({ error: false, text: "Spoken on his dashboard tab." });
    expect(s.sent).toEqual([{ verb: "voice.speak", args: { managerId: "m1", text: "Tes selesai" } }]);
  });

  test("speak in a Telegram conversation says it went as a voice note", async () => {
    const s = setup(() => ({ spoken: true, where: "telegram" }));
    expect(await s.call("speak", { text: "Halo" })).toEqual({ error: false, text: "Spoken on Telegram as a voice note." });
  });

  test("speak replies on switches voice replies as the manager, then speaks text in the same call", async () => {
    const s = setup((req) => (req.verb === "voice.replies" ? STATE : { spoken: false, where: null, why: "no open dashboard tab" }));
    const r = await s.call("speak", { replies: "on", text: "Oke" });
    expect(r).toEqual({ error: false, text: "Voice replies: dashboard on (in Telegram a voice note gets a spoken answer).\nNot spoken: no open dashboard tab." });
    expect(s.sent.map((x) => x.verb)).toEqual(["voice.replies", "voice.speak"]);
    expect(s.sent[0]!.args).toEqual({ managerId: "m1", on: true, by: "manager" });
  });

  test("bad input and host refusals come back as tool errors", async () => {
    const s = setup(() => { throw new HostCallError("voice replies turn on only while the owner is talking to this manager", 1); });
    expect(await s.call("speak", {})).toMatchObject({ error: true, text: "Give text to speak, or replies on|off." });
    expect(await s.call("speak", { replies: "maybe" })).toMatchObject({ error: true });
    expect(await s.call("speak", { replies: "on" })).toEqual({ error: true, text: "Voice replies not switched: voice replies turn on only while the owner is talking to this manager" });
    expect(s.sent).toHaveLength(1);
    const down = setup(() => { throw new HostDownError("socket gone"); });
    expect((await down.call("voice_use", { voice: "F2" })).text).toMatch(/^Voice not changed: claude-manager host is not reachable/);
  });

  test("voice_samples lists the numbers played; none played is an error with the reason", async () => {
    const s = setup(() => ({ samples: [{ n: 1, id: "F1", gender: "female" }, { n: 2, id: "F2", gender: "female", description: "calm" }], where: "computer" }));
    const r = await s.call("voice_samples", { match: "suara perempuan" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("Played on this computer: 1 = F1 (female); 2 = F2 (female), calm.");
    expect(s.sent[0]).toEqual({ verb: "voice.samples", args: { managerId: "m1", match: "suara perempuan" } });
    const none = setup(() => ({ samples: [], where: null, why: "samples just played; wait half a minute" }));
    expect(await none.call("voice_samples", {})).toEqual({ error: true, text: "No samples played: samples just played; wait half a minute." });
  });

  test("voice_use keeps the picked voice; an empty id is refused before the host", async () => {
    const s = setup(() => ({ voice: "F2" }));
    expect(await s.call("voice_use", { voice: " F2 " })).toEqual({ error: false, text: "The manager voice is now F2." });
    expect(await s.call("voice_use", { voice: "" })).toMatchObject({ error: true });
    expect(s.sent).toEqual([{ verb: "voice.use", args: { managerId: "m1", voice: "F2" } }]);
  });
});
