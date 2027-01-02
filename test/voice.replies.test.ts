import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import type { Explicit } from "../src/voice/voice.explicit.ts";
import { createVoiceReplies, FRESH_MS, REPLIES_IDLE_MS, type RepliesDeps, type VoiceReplies } from "../src/voice/voice.replies.ts";
import type { VoiceModeEvent, VoiceScope } from "../src/voice/voice.types.ts";

const dir = mkdtempSync(join(tmpdir(), "cm-voice-replies-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

function rig(over: Partial<RepliesDeps> = {}) {
  const r = {
    t: 1_000_000_000,
    quiet: false,
    token: "tok" as string | null,
    spoken: [] as { text: string; scope: VoiceScope; managerId?: string }[],
    /** Every streamed reply opened: its chunks in order and how it closed. */
    streams: [] as { chunks: string[]; closed: "end" | "cancel" | null; ownerAt?: number }[],
    /** What the engine was told to stop, and how often to load what a reply needs. */
    stops: [] as [why?: string, managerId?: string][],
    prepared: 0,
    samples: [] as { scope: VoiceScope; match?: string }[],
    events: [] as VoiceModeEvent[],
    voiceSet: [] as string[],
    file: join(dir, `replies-${n++}.json`),
  };
  const explicit: Explicit = {
    speak: async (text, scope, o) => (r.spoken.push({ text, scope, managerId: o?.managerId }), { spoken: true, where: "browser" }),
    openReply: (scope, managerId, o) => {
      const s = { chunks: [] as string[], closed: null as "end" | "cancel" | null, ownerAt: o?.ownerAt };
      r.streams.push(s);
      return {
        say: (chunk) => void (s.chunks.push(chunk), r.spoken.push({ text: chunk, scope, managerId })),
        next: () => {},
        end: () => void (s.closed ??= "end"),
        cancel: () => void (s.closed ??= "cancel"),
        done: Promise.resolve({ spoken: true, where: "browser" }),
      };
    },
    stopReply: (why, managerId) => (r.stops.push([why, managerId]), false),
    place: async () => ({ where: "browser" }),
    prepare: () => void r.prepared++,
    samples: async (scope, match) => (r.samples.push({ scope, match }), { samples: [], where: "browser" }),
    voices: async () => [{ id: "F1", gender: "female" }, { id: "M2", gender: "male" }],
    test: async () => ({ ok: true, ms: 0 }),
    preview: async () => ({ ok: true, ms: 0 }),
    greet: async () => ({ ok: true, ms: 0 }),
  };
  const make = () =>
    createVoiceReplies({
      explicit: () => explicit,
      token: async () => r.token,
      quiet: () => r.quiet,
      known: (id) => id !== "gone",
      setVoice: async (v) => void r.voiceSet.push(v),
      emit: (e) => void r.events.push(e),
      file: r.file,
      log: () => {},
      now: () => r.t,
      ...over,
    });
  return Object.assign(r, { make, v: make() });
}
const tick = () => new Promise((res) => setTimeout(res, 0));
const ev = (managerId: string, e: object) => ({ type: "ev", managerId, ev: e });
let msgs = 0;
/** One finished turn of `id`: the user line (null = a turn it started itself), then its messages, each with its own id: the same text under
 *  the same id is the same message, which is not read again (T-2345). */
function turn(v: VoiceReplies, id: string, user: string | null, ...texts: string[]) {
  if (user !== null) v.onEvent(ev(id, { type: "user", uuid: "u", text: user }));
  for (const text of texts) v.onEvent(ev(id, { type: "message", msgId: `msg${msgs++}`, text, toolUses: [] }));
  v.onEvent(ev(id, { type: "turn_end", subtype: "success", isError: false }));
}

describe("switching by the owner's words", () => {
  test("his words turn a dashboard conversation on and off, with a line and a voiceMode event", async () => {
    const h = rig();
    await tick();
    const on = h.v.ownerText("m1", "read it to me", "web");
    expect(on.flip).toBe("on");
    expect(on.line).toContain("Voice replies on");
    expect((await h.v.state()).web.m1).toMatchObject({ on: true, by: "owner" });
    expect(h.events.at(-1)).toMatchObject({ type: "voiceMode", managerId: "m1", scope: "web", on: true, ready: true });
    expect(h.v.ownerText("m1", "text only", "web")).toEqual({ flip: "off", line: "Voice replies off." });
    expect((await h.v.state()).web).toEqual({});
  });

  test("on a computer that can't speak it still turns on, ready false, and says so", async () => {
    const h = rig();
    h.token = null;
    h.v = h.make();
    await tick();
    const r = h.v.ownerText("m1", "voice mode", "web");
    expect(r.line).toBe("Voice replies on, but this computer can't speak; the answers stay written.");
    expect(r.line).not.toMatch(/claude-manager|\brun\b/);
    const s = await h.v.state();
    expect(s.web.m1?.on).toBe(true);
    expect(s.ready).toBe(false);
    expect(s.why).toContain("Voice can't run on this computer");
  });

  test("an ordinary message flips nothing", () => {
    const h = rig();
    expect(h.v.ownerText("m1", "deploy ke staging", "web")).toEqual({ flip: null, line: null });
  });

  test("on Telegram his words switch nothing: that chat stays text", async () => {
    const h = rig();
    expect(h.v.ownerText("m1", "voice mode", "telegram")).toEqual({ flip: null, line: null });
    expect(await h.v.state()).toMatchObject({ web: {} });
    expect(h.events).toEqual([]);
  });

  test("a message dictated with the chat mic leaves replies off; his switch words still flip them", async () => {
    const h = rig();
    await tick();
    expect(h.v.ownerText("m1", "saya mau cek status deploy", "web", true)).toEqual({ flip: null, line: null });
    expect((await h.v.state()).web).toEqual({});
    expect(h.v.ownerText("m1", "bacakan balasannya", "web", true).flip).toBe("on");
    expect((await h.v.state()).web.m1).toMatchObject({ on: true, by: "owner" });
    // Already on: a dictated message keeps it on; stop words still turn it off.
    expect(h.v.ownerText("m1", "lanjut", "web", true)).toEqual({ flip: null, line: null });
    expect((await h.v.state()).web.m1?.on).toBe(true);
    expect(h.v.ownerText("m1", "pakai teks", "web", true).flip).toBe("off");
    expect((await h.v.state()).web).toEqual({});
  });
});

describe("the 15-minute window", () => {
  test("a manager turns replies on only while the owner wrote to it in the last 15 minutes; off always works", async () => {
    const h = rig();
    await expect(h.v.handlers["voice.replies"]({ managerId: "m1", on: true })).rejects.toThrow("15 minutes");
    h.v.ownerText("m1", "halo", "web");
    const s = await h.v.handlers["voice.replies"]({ managerId: "m1", on: true });
    expect(s.web.m1).toMatchObject({ on: true, by: "manager" });
    h.t += FRESH_MS;
    await expect(h.v.handlers["voice.replies"]({ managerId: "m1", scope: "web", on: true })).rejects.toThrow();
    expect((await h.v.handlers["voice.replies"]({ managerId: "m1", scope: "web", on: false })).web).toEqual({});
  });

  test("the owner's own dashboard click turns replies on without a recent message (T-825)", async () => {
    const h = rig();
    const s = await h.v.handlers["voice.replies"]({ managerId: "m1", scope: "web", on: true, by: "owner" });
    expect(s.web.m1).toMatchObject({ on: true, by: "owner" });
  });

  test("the Telegram chat can't turn voice replies on, even right after he wrote there", async () => {
    const h = rig();
    h.v.ownerText("m1", "halo", "telegram");
    await expect(h.v.handlers["voice.replies"]({ managerId: "m1", on: true })).rejects.toThrow("only in the dashboard");
    await expect(h.v.handlers["voice.replies"]({ managerId: "m1", scope: "telegram", on: true })).rejects.toThrow("only in the dashboard");
    expect((await h.v.handlers["voice.replies"]({ managerId: "m1", scope: "telegram", on: false })).web).toEqual({});
  });

  test("speak, samples and use need the window too", async () => {
    const h = rig();
    expect((await h.v.handlers["voice.speak"]({ managerId: "m1", text: "hi" })).spoken).toBe(false);
    expect((await h.v.handlers["voice.samples"]({ managerId: "m1" })).why).toContain("15 minutes");
    await expect(h.v.handlers["voice.use"]({ managerId: "m1", voice: "F1" })).rejects.toThrow();
    expect(h.spoken).toEqual([]);
    expect(h.voiceSet).toEqual([]);
  });

  test("speak goes where he wrote, at most once per 5 seconds", async () => {
    const h = rig();
    h.v.ownerText("m1", "halo", "web");
    expect((await h.v.handlers["voice.speak"]({ managerId: "m1", text: "Sudah." })).spoken).toBe(true);
    expect((await h.v.handlers["voice.speak"]({ managerId: "m1", text: "Lagi." })).why).toContain("5 seconds");
    h.t += 5000;
    await h.v.handlers["voice.speak"]({ managerId: "m1", text: "x".repeat(5000) });
    expect(h.spoken.map((s) => [s.scope, s.text.length])).toEqual([["web", 6], ["web", 1000]]);
    expect(h.spoken.map((s) => s.managerId)).toEqual(["m1", "m1"]);
  });

  test("use saves only a voice the server lists", async () => {
    const h = rig();
    h.v.ownerText("m1", "halo", "web");
    await expect(h.v.handlers["voice.use"]({ managerId: "m1", voice: "Z9" })).rejects.toThrow("no voice");
    expect(await h.v.handlers["voice.use"]({ managerId: "m1", voice: "M2" })).toEqual({ voice: "M2" });
    expect(h.voiceSet).toEqual(["M2"]);
  });

  test("samples play in the conversation he used and pass the match on", async () => {
    const h = rig();
    h.v.ownerText("m1", "kasih contoh suara perempuan", "web");
    await h.v.handlers["voice.samples"]({ managerId: "m1", match: "perempuan" });
    expect(h.samples).toEqual([{ scope: "web", match: "perempuan" }]);
  });
});

describe("spoken replies", () => {
  test("his turn in a conversation that is on is spoken there as written; quiet hours do not stop it", async () => {
    const h = rig();
    h.quiet = true;
    h.v.ownerText("m1", "bacakan", "web");
    turn(h.v, "m1", "bacakan", "Deploy selesai.");
    expect(h.spoken).toEqual([{ text: "Deploy selesai.", scope: "web", managerId: "m1" }]);
    expect(h.streams.map((s) => s.closed)).toEqual(["end"]);
  });

  describe("streamed", () => {
    const delta = (v: VoiceReplies, text: string, msgId = "m") => v.onEvent(ev("m1", { type: "delta", msgId, kind: "text", text }));
    const on = () => {
      const h = rig();
      h.v.ownerText("m1", "bacakan", "web");
      h.v.onEvent(ev("m1", { type: "user", uuid: "u", text: "bacakan" }));
      return h;
    };

    test("his turn's stream carries when he sent the message (Response speed); a turn the manager started does not", () => {
      const h = on();
      const sentAt = h.t;
      h.t += 1500;
      delta(h.v, "Saya cek dulu ya. ");
      expect(h.streams[0]!.ownerAt).toBe(sentAt);
      h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
      delta(h.v, "Satu kabar lagi untukmu. ");
      expect(h.streams).toHaveLength(2);
      expect(h.streams[1]!.ownerAt).toBeUndefined();
    });

    test("deltas are spoken in order before the turn ends, and turn_end closes the stream", () => {
      const h = on();
      delta(h.v, "Saya cek dulu ya. Satu momen");
      expect(h.spoken.map((s) => s.text)).toEqual(["Saya cek dulu ya."]);
      delta(h.v, " lagi. Selesai");
      h.v.onEvent(ev("m1", { type: "message", msgId: "m", text: "Saya cek dulu ya. Satu momen lagi. Selesai", toolUses: [] }));
      h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
      expect(h.streams).toHaveLength(1);
      expect(h.streams[0]!.chunks).toEqual(["Saya cek dulu ya.", "Satu momen lagi. Selesai."]);
      expect(h.streams[0]!.closed).toBe("end");
    });

    test("thinking deltas are not read, and the finished messages are not spoken again", () => {
      const h = on();
      h.v.onEvent(ev("m1", { type: "delta", msgId: "m", kind: "thinking", text: "Rahasia dalam pikiran. " }));
      delta(h.v, "Jawaban untukmu.");
      h.v.onEvent(ev("m1", { type: "message", msgId: "m", text: "Jawaban untukmu.", toolUses: [] }));
      h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
      expect(h.streams[0]!.chunks).toEqual(["Jawaban untukmu."]);
    });

    test("a short line before a tool call is spoken at its own message end, the next message starts fresh", () => {
      const h = on();
      delta(h.v, "Saya cek dulu");
      h.v.onEvent(ev("m1", { type: "message", msgId: "m", text: "Saya cek dulu", toolUses: [] }));
      delta(h.v, "Hasilnya aman.", "m2");
      h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
      expect(h.streams[0]!.chunks).toEqual(["Saya cek dulu.", "Hasilnya aman."]);
    });

    test("a new owner message cancels the chunks still queued", () => {
      const h = on();
      delta(h.v, "Kalimat pertama yang panjang. ");
      h.v.onEvent(ev("m1", { type: "user", uuid: "u2", text: "stop dulu" }));
      expect(h.streams[0]!.closed).toBe("cancel");
      delta(h.v, "Sisa pesan yang lama. "); // the rest of the message he stopped stays unread
      expect(h.streams).toHaveLength(1);
      delta(h.v, "Balasan baru yang lain. ", "m2"); // a new message, as the app numbers them
      expect(h.streams[0]!.chunks).toEqual(["Kalimat pertama yang panjang."]); // nothing more goes to the old reply
      expect(h.streams[1]!.chunks).toEqual(["Balasan baru yang lain."]);
    });

    // Until T-2345 any interrupt or failed end cut it, and so did a manager's own speak: now only what the owner does.
    test("his own interrupt cancels; so does turning voice replies off; another interrupt and a manager's own speak do not", async () => {
      const a = on();
      delta(a.v, "Kalimat pertama yang panjang. ");
      a.v.onEvent(ev("m1", { type: "turn_end", subtype: "interrupted", isError: false, cut: { by: "owner" } }));
      expect(a.streams[0]!.closed).toBe("cancel");
      expect(a.stops.at(-1)).toEqual(["he interrupted the manager", "m1"]);

      const d = on();
      delta(d.v, "Kalimat pertama yang panjang. ");
      d.v.onEvent(ev("m1", { type: "turn_end", subtype: "interrupted", isError: false }));
      expect(d.streams[0]!.closed).toBe("end");

      const b = on();
      delta(b.v, "Kalimat pertama yang panjang. ");
      b.v.ownerText("m1", "pakai teks", "web");
      expect(b.streams[0]!.closed).toBe("cancel");

      const c = on();
      delta(c.v, "Kalimat pertama yang panjang. ");
      await c.v.handlers["voice.speak"]({ managerId: "m1", text: "Sudah." });
      expect(c.streams[0]!.closed).toBeNull();
    });

    test("a conversation that is off, or a Telegram turn, opens no stream", () => {
      const h = rig();
      h.v.ownerText("m1", "halo", "web");
      h.v.onEvent(ev("m1", { type: "user", uuid: "u", text: "halo" }));
      delta(h.v, "Hai juga. ");
      h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
      const t = on();
      t.v.onEvent(ev("m1", { type: "user", uuid: "u", text: `${TELEGRAM_LABEL}\nhalo` }));
      delta(t.v, "Hai juga. ");
      expect([h.streams.length, t.streams.length]).toEqual([0, 0]);
      expect(t.spoken).toEqual([]);
    });
  });

  test("a Telegram turn is never spoken, even with the dashboard conversation on", () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.ownerText("m1", "voice mode", "telegram");
    turn(h.v, "m1", `${TELEGRAM_LABEL}\nvoice mode`, "Oke.");
    expect(h.spoken).toEqual([]);
  });

  test("a conversation that is off is not spoken", () => {
    const h = rig();
    h.v.ownerText("m1", "halo", "web");
    turn(h.v, "m1", "halo", "Hai.");
    expect(h.spoken).toEqual([]);
  });

  test("its own follow-ups follow quiet hours and go to the dashboard only", () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.ownerText("m1", "voice mode", "telegram");
    h.quiet = true;
    turn(h.v, "m1", null, "Worker selesai.");
    expect(h.spoken).toEqual([]);
    h.quiet = false;
    turn(h.v, "m1", null, "Worker selesai.");
    expect(h.spoken.map((s) => s.scope)).toEqual(["web"]);
  });

  test("no double speech: a turn that used speak is not spoken again", async () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.onEvent(ev("m1", { type: "user", uuid: "u", text: "bacakan" }));
    await h.v.handlers["voice.speak"]({ managerId: "m1", text: "Halo." });
    h.v.onEvent(ev("m1", { type: "message", msgId: "m", text: "Halo.", toolUses: [] }));
    h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false }));
    expect(h.spoken).toHaveLength(1);
  });

  // Until T-2345 a finished message without deltas was read only at the turn's end, so an interrupt came before it. It is read at once now;
  // his interrupt drops what of it is still to be read.
  test("a turn he interrupts stops being read", () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.onEvent(ev("m1", { type: "user", uuid: "u", text: "x" }));
    h.v.onEvent(ev("m1", { type: "message", msgId: "m", text: "Hal", toolUses: [] }));
    expect(h.streams.map((s) => s.closed)).toEqual([null]);
    h.v.onEvent(ev("m1", { type: "turn_end", subtype: "interrupted", isError: false, cut: { by: "owner" } }));
    expect(h.spoken.map((s) => s.text)).toEqual(["Hal."]);
    expect(h.streams.map((s) => s.closed)).toEqual(["cancel"]);
  });
});

describe("idle switch-off and persistence", () => {
  test("off after 6 hours with no owner message there; an owner message restarts the count", async () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.ownerText("m2", "bacakan", "web");
    h.t += REPLIES_IDLE_MS - 1000;
    h.v.ownerText("m1", "lanjut", "web");
    h.t += 1000;
    const s = await h.v.state();
    expect(s.web.m1?.on).toBe(true);
    expect(s.web.m2).toBeUndefined();
    expect(h.events.at(-1)).toMatchObject({ managerId: "m2", scope: "web", on: false, reason: "idle" });
    h.t += REPLIES_IDLE_MS;
    expect((await h.v.state()).web).toEqual({});
  });

  test("saved 0600 and read back; forgotten managers dropped; a broken file reads as all off", async () => {
    const h = rig();
    h.v.ownerText("m1", "bacakan", "web");
    h.v.ownerText("gone", "bacakan", "web");
    h.v.dispose();
    expect(statSync(h.file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(h.file, "utf8")).version).toBe(1);
    const again = h.make();
    expect(Object.keys((await again.state()).web)).toEqual(["m1"]);
    again.dispose();
    writeFileSync(h.file, "{nope");
    const broken = h.make();
    expect(await broken.state()).toMatchObject({ web: {} });
    broken.dispose();
  });

  test("an older file with a Telegram mode still loads; the Telegram part is dropped when saved", async () => {
    const h = rig();
    h.v.dispose();
    writeFileSync(h.file, JSON.stringify({ version: 1, web: { m1: { on: true, at: h.t, by: "owner" } }, telegram: { on: true, at: h.t, by: "owner" } }));
    const old = h.make();
    const s = await old.state();
    expect(s).toEqual({ web: { m1: { on: true, at: h.t, by: "owner" } }, ready: true, why: null });
    old.ownerText("m1", "pakai teks", "web");
    expect(JSON.parse(readFileSync(h.file, "utf8"))).not.toHaveProperty("telegram");
    old.dispose();
  });
});

describe("a called message is answered aloud, the speaker button unchanged", () => {
  const MIN = 60_000;
  const call = (v: VoiceReplies, id = "m1", text = "cek pekerjaan") => v.ownerText(id, text, "web", true, true);
  const said = (h: ReturnType<typeof rig>) => h.spoken.map((s) => s.text).join(" ");

  test("the answer is read as it is written; no voiceMode event, no mode on, no other manager", async () => {
    const h = rig();
    await tick();
    call(h.v);
    turn(h.v, "m1", "cek pekerjaan", "Semua beres.");
    expect(h.streams).toHaveLength(1);
    expect(said(h)).toContain("Semua beres.");
    expect((await h.v.state()).web).toEqual({});
    expect(h.events).toEqual([]);
    turn(h.v, "m2", "cek", "Dari manajer lain.");
    expect(h.streams).toHaveLength(1);
  });

  test.each([["typed", "web"], ["from Telegram", "telegram"]] as const)("a message of his %s ends it", async (_name, scope) => {
    const h = rig();
    await tick();
    call(h.v);
    h.v.ownerText("m1", "lanjut", scope);
    turn(h.v, "m1", "lanjut", "Jawaban tertulis.");
    expect(h.streams).toEqual([]);
  });

  test("with the speaker on, a typed answer after a call is still read", async () => {
    const h = rig();
    await tick();
    h.v.ownerText("m1", "voice mode", "web");
    call(h.v);
    h.v.ownerText("m1", "lanjut", "web");
    turn(h.v, "m1", "lanjut", "Masih dibaca.");
    expect(said(h)).toContain("Masih dibaca.");
  });

  test("later reports are read for 30 minutes, not after", async () => {
    const h = rig();
    await tick();
    call(h.v);
    h.t += 10 * MIN;
    turn(h.v, "m1", null, "Laporan pekerja.");
    expect(said(h)).toContain("Laporan pekerja.");
    h.t += 21 * MIN;
    turn(h.v, "m1", null, "Sudah lewat.");
    expect(said(h)).not.toContain("Sudah lewat.");
  });

  test("in quiet hours his own turn is read, a later report is not", async () => {
    const h = rig();
    await tick();
    h.quiet = true;
    call(h.v);
    turn(h.v, "m1", "cek pekerjaan", "Jawaban langsung.");
    turn(h.v, "m1", null, "Laporan malam.");
    expect(said(h)).toContain("Jawaban langsung.");
    expect(said(h)).not.toContain("Laporan malam.");
  });

  test.each([false, true])("his off words in a called message stop the reading (speaker on: %p)", async (on) => {
    const h = rig();
    await tick();
    if (on) h.v.ownerText("m1", "voice mode", "web");
    expect(call(h.v, "m1", "matikan suara").flip).toBe("off");
    turn(h.v, "m1", "matikan suara", "Diam.");
    expect(h.streams).toEqual([]);
  });
});

describe("the ear moves the speaker: soft off, and on in the middle of a message (T-2782)", () => {
  async function ear() {
    const h = rig();
    await tick();
    const put = (on: boolean, soft?: boolean, id = "m1") => h.v.handlers["voice.replies"]({ managerId: id, scope: "web", on, by: "owner", ...(soft === undefined ? {} : { soft }) });
    return Object.assign(h, {
      put,
      asks: (text = "cek") => (h.v.ownerText("m1", text, "web"), h.v.onEvent(ev("m1", { type: "user", uuid: "u", text }))),
      delta: (text: string, msgId = "a") => h.v.onEvent(ev("m1", { type: "delta", msgId, kind: "text", text })),
      message: (text: string, msgId = "a") => h.v.onEvent(ev("m1", { type: "message", msgId, text, toolUses: [] })),
      end: () => h.v.onEvent(ev("m1", { type: "turn_end", subtype: "success", isError: false })),
      said: () => h.spoken.map((s) => s.text).join(" "),
      hushed: () => h.stops.filter(([why]) => why === "voice replies were turned off").length,
    });
  }
  const ONE = "Kalimat pertama yang panjang.";
  const TWO = "Kalimat kedua yang panjang.";

  test("soft off: the running turn is read to its end, also its next message; nothing of a later turn", async () => {
    const h = await ear();
    await h.put(true);
    h.asks();
    h.delta(`${ONE} `);
    await h.put(false, true);
    expect((await h.v.state()).web).toEqual({});
    expect(h.events.at(-1)).toMatchObject({ managerId: "m1", on: false });
    h.delta(TWO);
    h.message(`${ONE} ${TWO}`);
    h.message("Pesan berikutnya.", "b");
    h.end();
    expect(h.said()).toBe(`${ONE} ${TWO} Pesan berikutnya.`);
    expect([h.streams.length, h.streams[0]!.closed, h.hushed()]).toEqual([1, "end", 0]);
    turn(h.v, "m1", null, "Laporan pekerja.");
    expect(h.said()).not.toContain("Laporan");
  });

  test("soft off with no turn running: nothing stays", async () => {
    const h = await ear();
    await h.put(true);
    turn(h.v, "m1", "cek", "Selesai.");
    await h.put(false, true);
    turn(h.v, "m1", null, "Laporan pekerja.");
    expect(h.said()).toBe("Selesai.");
  });

  test("soft off, then his next message there: that answer is not read, nor the rest of the old one", async () => {
    const h = await ear();
    await h.put(true);
    h.asks();
    h.delta(`${ONE} `);
    await h.put(false, true);
    h.asks("lanjut");
    h.delta(TWO);
    h.message("Jawaban baru.", "b");
    h.end();
    expect(h.said()).toBe(ONE);
  });

  test("soft off, then on: one reading, no sentence twice, and the next turn is read too", async () => {
    const h = await ear();
    await h.put(true);
    h.asks();
    h.delta(`${ONE} `);
    await h.put(false, true);
    await h.put(true);
    h.delta(TWO);
    h.message(`${ONE} ${TWO}`);
    h.end();
    expect(h.said()).toBe(`${ONE} ${TWO}`);
    expect(h.streams).toHaveLength(1);
    turn(h.v, "m1", null, "Laporan pekerja.");
    expect(h.said()).toContain("Laporan");
  });

  test("a hard off after a soft one is silent at once", async () => {
    const h = await ear();
    await h.put(true);
    h.asks();
    h.delta(`${ONE} `);
    await h.put(false, true);
    await h.put(false);
    h.delta(TWO);
    h.end();
    expect([h.said(), h.hushed()]).toEqual([ONE, 1]); // the engine was told to stop, and nothing more is made
  });

  test("switched on in the middle of a message: read whole from its first word, once", async () => {
    const h = await ear();
    h.asks();
    h.delta(`${ONE} `);
    await h.put(true);
    h.delta(TWO);
    h.message(`${ONE} ${TWO}`);
    h.end();
    expect(h.said()).toBe(`${ONE} ${TWO}`);
  });

  test("the message he muted is not read when he switches on again; the next one is", async () => {
    const h = await ear();
    await h.put(true);
    h.asks();
    h.delta(`${ONE} `);
    await h.put(false);
    await h.put(true);
    h.delta(TWO);
    h.message(`${ONE} ${TWO}`);
    h.message("Yang baru.", "b");
    h.end();
    expect(h.said()).toBe(`${ONE} Yang baru.`);
  });

  /** He calls the busy m1, whose speaker the ear lit: it still works on something else. */
  async function calledBusy() {
    const h = await ear();
    await h.put(true);
    h.asks("yang lama");
    h.v.ownerText("m1", "cek pekerjaan", "web", true, true);
    return h;
  }
  const answers = (h: Awaited<ReturnType<typeof ear>>) => {
    h.end();
    h.v.onEvent(ev("m1", { type: "user", uuid: "c", text: "cek pekerjaan" }));
    h.delta(`${ONE} `, "b");
    h.delta(TWO, "b");
    h.message(`${ONE} ${TWO}`, "b");
    h.end();
  };

  test("T-2789 case 10: called while busy, and he opens another chat before it starts: its answer is read, once and whole", async () => {
    const h = await calledBusy();
    await h.put(false, true);
    expect((await h.v.state()).web).toEqual({});
    answers(h);
    expect([h.said(), h.streams.length]).toEqual([`${ONE} ${TWO}`, 1]);
    h.asks("lanjut"); // typed: the call is over
    h.message("Tertulis saja.", "d");
    expect(h.said()).not.toContain("Tertulis");
  });

  test("called with the speaker on all the time: one reading", async () => {
    const h = await calledBusy();
    answers(h);
    expect([h.said(), h.streams.length]).toEqual([`${ONE} ${TWO}`, 1]);
  });

  test("T-2789 case 11: a hard off after the call is silent, also after a soft one", async () => {
    for (const soft of [false, true]) {
      const h = await calledBusy();
      if (soft) {
        await h.put(false, true);
        h.end(); // the old turn is over: only the call keeps it aloud
      }
      await h.put(false);
      answers(h);
      expect(h.said()).toBe("");
    }
  });

  test("soft together with on is only on", async () => {
    const h = await ear();
    await h.put(true, true);
    expect((await h.v.state()).web.m1?.on).toBe(true);
    turn(h.v, "m1", null, "Dibaca.");
    expect(h.said()).toBe("Dibaca.");
  });
});
