import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_FIRST_LINE } from "../src/commands/hook.context.ts";
import { claimed } from "../src/server/voice.turns.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { EXPLICIT_PER_HOUR } from "../src/voice/voice.explicit.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { createVoiceReplies } from "../src/voice/voice.replies.ts";
import { SPOKEN_LINE, TALK_LINE } from "../src/voice/voice.spoken.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

// Each clip names the chat message it reads, and `voice.read` reads an answer on request (T-2748). The real engine, fake speech calls:
// nothing is played.

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
const dir = mkdtempSync(join(tmpdir(), "cm-voice-read-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;

async function rig({ on = true } = {}) {
  const r = {
    t: 1_000_000_000,
    quiet: false,
    noEngine: false,
    /** This computer can play; `played` counts what it would have. */
    canPlay: false,
    played: 0,
    token: "" as string | null,
    frames: [] as BrowserClip[],
    speech: [] as string[],
    /** A speech call waits for this before it answers. */
    hold: null as null | Promise<void>,
  };
  const fetchFake = (async (_url: string, init: RequestInit) => {
    r.speech.push(String(JSON.parse(String(init.body)).input));
    await r.hold;
    return new Response(new Uint8Array([1, 2, 3]));
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false }),
    speech: { builtIn: null, files: fakeFiles() }, token: async () => "", lang: () => "id", quiet: () => r.quiet, telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => void r.frames.push(c),
    nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {},
    now: () => r.t, claudeBin: "claude", model: "haiku", volume: () => 0, timing: { retryMs: 0, floorStepMs: 2 }, fetch: fetchFake, warm: () => {},
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }), probe: async () => ({ hidIdleMs: 0, locked: !r.canPlay, mediaAwake: false }),
    play: async () => void r.played++, canPlay: () => r.canPlay, secrets: async () => [],
  });
  await host.handlers["voice.seen"]({ visible: true, audio: true });
  const v = createVoiceReplies({
    explicit: () => (r.noEngine ? undefined : host.explicit), token: async () => r.token, quiet: () => r.quiet, known: () => true, setVoice: async () => {}, emit: () => {},
    file: join(dir, `replies-${files++}.json`), log: () => {}, now: () => r.t,
  });
  if (on) await v.handlers["voice.replies"]({ managerId: "m1", on: true, by: "owner" });
  /** Until nothing new was made or sent for a moment. */
  const settle = async () => {
    for (let calm = 0, last = -1; calm < 5; ) {
      await Bun.sleep(3);
      const now = r.speech.length + r.frames.length;
      calm = now === last ? calm + 1 : 0;
      last = now;
    }
  };
  const ev = (e: object) => v.onEvent({ type: "ev", managerId: "m1", ev: e });
  const m = {
    user: (text = "lanjut") => (v.ownerText("m1", text, "web"), ev({ type: "user", uuid: "u", text })),
    report: () => ev({ type: "user", uuid: "u", text: `${APP_MARK} Task T-1 is done.` }),
    delta: (msgId: string, text: string) => ev({ type: "delta", msgId, kind: "text", text }),
    message: (msgId: string, text: string) => ev({ type: "message", msgId, text, toolUses: [] }),
    tool: () => ev({ type: "tool_result", toolUseId: "t", isError: false, preview: "ok" }),
    end: () => ev({ type: "turn_end", subtype: "success", isError: false }),
    read: (...parts: [id: string, text: string][]) => v.handlers["voice.read"]({ managerId: "m1", parts: parts.map(([id, text]) => ({ id, text })) }),
  };
  /** Each frame sent to the tabs as its words and message id; an `end` frame is "END", the stop frame "STOP". */
  const sent = () => r.frames.map((f) => (f.stop ? "STOP" : f.end ? "END" : `${f.msgId ?? "-"}: ${f.text}`));
  /** Time passes in steps, the page saying it is there, until nothing more is made. */
  const drain = async () => {
    await settle();
    for (let made = -1; made !== r.speech.length + r.frames.length; ) {
      made = r.speech.length + r.frames.length;
      r.t += 30_000;
      await host.handlers["voice.seen"]({ visible: true, audio: true });
      await settle();
    }
  };
  return Object.assign(r, { host, v, settle, drain, sent, ...m });
}

describe("the message each clip reads", () => {
  test("two messages around a tool call: each clip carries its own message's id", async () => {
    const h = await rig();
    h.user();
    h.delta("a", "Saya baca dulu berkasnya");
    h.tool();
    h.delta("b", "Semua tes sudah lulus.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["a: Saya baca dulu berkasnya.", "b: Semua tes sudah lulus.", "END"]);
    expect(h.frames.at(-1)!.msgId).toBeUndefined();
  });

  test("text that streams and then arrives whole is read once, under one id", async () => {
    const h = await rig();
    h.user();
    h.delta("a", "Semua tes sudah lulus. ");
    h.delta("a", "Saya lanjut ke rilis.");
    h.message("a", "Semua tes sudah lulus. Saya lanjut ke rilis.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["a: Semua tes sudah lulus.", "a: Saya lanjut ke rilis.", "END"]);
  });

  test("a finished message that waited behind a streaming one keeps its own id", async () => {
    const h = await rig();
    h.user();
    h.delta("a", "Bagian yang mengalir.");
    h.message("a", "Bagian lain yang utuh.");
    h.message("b", "Pesan berikutnya.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["a: Bagian yang mengalir.", "a: Bagian lain yang utuh.", "b: Pesan berikutnya.", "END"]);
  });

  test("a message without an id gives no msgId", async () => {
    const h = await rig();
    h.user();
    h.message("", "Tanpa nomor pesan.");
    h.end();
    await h.settle();
    expect(h.frames[0]!.text).toBe("Tanpa nomor pesan.");
    expect("msgId" in h.frames[0]!).toBe(false);
  });

  test("a turn a worker's report started, with no tool call, has the msgId too", async () => {
    const h = await rig();
    h.report();
    h.message("a", "Pekerjanya sudah selesai.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["a: Pekerjanya sudah selesai.", "END"]);
  });

  test("a page that hands back its clips keeps their msgId", () => {
    const [turn] = claimed([{ id: "c1", text: "halo", at: 1, turn: "t1", seq: 0, msgId: "a" }], () => false, 1);
    expect(turn!.kept[0]!.msgId).toBe("a");
  });
});

describe("voice.read", () => {
  test("reads the parts in order, each clip with its part's id, then one end frame", async () => {
    const h = await rig();
    expect(await h.read(["p1", "Jawaban bagian pertama."], ["p0", "  "], ["p2", "Jawaban bagian kedua."])).toMatchObject({ spoken: true });
    await h.settle();
    expect(h.sent()).toEqual(["STOP", "p1: Jawaban bagian pertama.", "p2: Jawaban bagian kedua.", "END"]);
    expect(h.frames.slice(1).map((f) => f.managerId)).toEqual(["m1", "m1", "m1"]);
  });

  test("answers before anything was heard", async () => {
    const h = await rig();
    const gate = Promise.withResolvers<void>();
    h.hold = gate.promise;
    expect(await h.read(["p1", "Jawaban yang panjang."])).toMatchObject({ spoken: true });
    expect(h.sent()).toEqual(["STOP"]);
    gate.resolve();
    await h.settle();
    expect(h.sent()).toEqual(["STOP", "p1: Jawaban yang panjang.", "END"]);
  });

  test("a short part is not left out when minutes of speech are ahead of it", async () => {
    const h = await rig();
    await h.read(["long", `${"kata ".repeat(600)}akhir.`], ["short", "Yang pendek."], ["last", "Penutup."]);
    await h.drain();
    expect(h.sent()).toContain("short: Yang pendek.");
  });

  test("400 short parts are all read and count as one toward the hourly cap", async () => {
    const h = await rig({ on: false });
    // One place is left in the hour.
    for (let i = 0; i < EXPLICIT_PER_HOUR - 1; i++) await h.host.explicit!.speak("x", "web");
    const used = h.speech.length;
    await h.read(...Array.from({ length: 400 }, (_, i): [string, string] => [`p${i}`, `Bagian ${i}.`]));
    await h.drain();
    expect(h.frames.filter((f) => f.msgId).map((f) => f.msgId)).toEqual(Array.from({ length: 400 }, (_, i) => `p${i}`));
    expect(h.speech.length - used).toBe(400);
    // The 400 took that one place, and no more than that.
    expect(await h.host.explicit!.speak("x", "web")).toMatchObject({ spoken: false, why: expect.stringContaining("hourly") });
  }, 60_000);

  test("while another manager's answer is paused in a page, long over by the clock: stop first, then the new clips", async () => {
    const h = await rig();
    h.user();
    h.message("a", "Jawaban manajer pertama.");
    h.end();
    await h.settle();
    h.t += 10 * 60_000;
    await h.host.handlers["voice.seen"]({ visible: true, audio: true });
    await h.v.handlers["voice.read"]({ managerId: "m2", parts: [{ id: "q", text: "Jawaban yang kedua." }] });
    await h.settle();
    expect(h.sent()).toEqual(["a: Jawaban manajer pertama.", "END", "STOP", "q: Jawaban yang kedua.", "END"]);
    expect(Object.keys((await h.v.state()).web)).toEqual(["m1"]);
  });

  test("works with spoken replies off and in quiet hours, and leaves them off", async () => {
    const h = await rig({ on: false });
    h.quiet = true;
    expect(await h.read(["p1", "Dibaca atas permintaan."])).toMatchObject({ spoken: true });
    await h.settle();
    expect(h.sent()).toEqual(["STOP", "p1: Dibaca atas permintaan.", "END"]);
    expect((await h.v.state()).web).toEqual({});
  });

  test("stops the reply being read: only the new one goes on", async () => {
    const h = await rig();
    const gate = Promise.withResolvers<void>();
    h.hold = gate.promise;
    h.user();
    h.message("a", "Balasan lama yang sedang dibaca.");
    await h.settle();
    await h.read(["p1", "Jawaban yang diminta."]);
    h.hold = null;
    gate.resolve();
    await h.settle();
    expect(h.sent().filter((s) => s !== "STOP" && s !== "END")).toEqual(["p1: Jawaban yang diminta."]);
  });

  test("pressed twice fast: only the second is heard", async () => {
    const h = await rig();
    await Promise.all([h.read(["p1", "Yang pertama."]), h.read(["p2", "Yang kedua."])]);
    await h.settle();
    expect(h.sent().filter((s) => s !== "STOP" && s !== "END")).toEqual(["p2: Yang kedua."]);
  });

  test("his new message ends it", async () => {
    const h = await rig();
    const gate = Promise.withResolvers<void>();
    h.hold = gate.promise;
    await h.read(["p1", "Jawaban yang diminta."]);
    h.user("berhenti dulu");
    gate.resolve();
    await h.settle();
    expect(h.sent().filter((s) => s.startsWith("p1"))).toEqual([]);
  });

  test("says why when nothing can speak, the voice is not running, or there is nothing to read", async () => {
    const h = await rig();
    expect(await h.read(["p1", "  "])).toEqual({ spoken: false, where: null, why: "give the text to read" });
    h.token = null;
    expect(await h.read(["p1", "Halo."])).toMatchObject({ spoken: false, why: expect.stringContaining("Voice can't run") });
    h.token = "";
    h.noEngine = true;
    expect(await h.read(["p1", "Halo."])).toMatchObject({ spoken: false, why: expect.stringContaining("the voice is not running") });
    expect(h.frames).toEqual([]);
  });

  test("names the place that was chosen, and says why when there is none, without stopping what is read", async () => {
    const h = await rig();
    await h.host.handlers["voice.pages"]({ open: 1, on: 0 });
    expect(await h.read(["p1", "Halo."])).toEqual({ spoken: false, where: null, why: "voice is off in the open dashboard page" });
    await h.settle();
    expect([h.frames, h.played]).toEqual([[], 0]);
    h.canPlay = true;
    await h.host.handlers["voice.pages"]({ open: 0, on: 0 });
    expect(await h.read(["p1", "Halo."])).toEqual({ spoken: true, where: "computer" });
    await h.settle();
    expect(h.played).toBe(1);
    await h.host.handlers["voice.pages"]({ open: 1, on: 1 });
    expect(await h.read(["p2", "Halo lagi."])).toEqual({ spoken: true, where: "browser" });
    await h.settle();
    expect([h.sent().filter((s) => s.startsWith("p")), h.played]).toEqual([["p2: Halo lagi."], 1]);
  });
});

describe("what a manager is told when it is heard", () => {
  test("it answers in full, not short", () => {
    expect(VOICE_FIRST_LINE).toEndWith("then work, then answer in full.");
    expect(SPOKEN_LINE).toBe("This owner message was spoken and transcribed (speech-to-text): expect mis-heard words; ask back if a key word is unclear. Answer easy to listen to, and as complete as in writing.");
    expect(TALK_LINE).toContain("your usual form of address. All of it is read aloud, so being heard is no reason to say less: what you found or did, why, what it means for him and what comes next, until he can go on without asking you again. Short sentences");
  });
});
