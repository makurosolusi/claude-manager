import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapLine, newMapState } from "../src/host/chat.events.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { FORWARDED_LABEL,TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { EXPLICIT_PER_HOUR } from "../src/voice/voice.explicit.ts";
import { BRIDGE, clipMs, ReplyFloor, SPOKEN_MS_PER_CHAR } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { createVoiceReplies } from "../src/voice/voice.replies.ts";
import { cleanForSpeech } from "../src/voice/voice.speech.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { ClipQueue } from "../src/web/lib/voice.queue.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

// Every message a manager writes is read aloud, also in the middle of hours of work (T-2345): host events in, clips out, played through the
// page's own queue. Fakes only: no real speech calls, nothing is played.

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
const dir = mkdtempSync(join(tmpdir(), "cm-voice-midwork-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;

/** What the manager's app sends when a helper reports: a delivered prompt, not the owner's words. */
const REPORT = `${APP_MARK} Task T-1 is done.`;

/** About 100 s of speech. */
const LONG = (i: number) => `Bagian ${i}. ${"kata ".repeat(290)}akhir ${i}.`;

/** `computer`: no page is open and this computer plays. */
async function rig({ tab = true, slowSecrets = false, computer = false } = {}) {
  let unlock = () => {};
  const r = {
    /** Times the voice was loaded ahead, and the vault was read. */
    warmed: 0,
    asked: 0,
    /** The slow vault answers the first time it is asked; after that it never does. */
    unlock: () => unlock(),
    t: 1_000_000_000,
    quiet: false,
    recording: false,
    speech: [] as string[],
    frames: [] as BrowserClip[],
    log: [] as string[],
    /** The status a speech call answers, and an optional wait before it does. */
    status: (_input: string): number => 200,
    hold: null as null | ((input: string) => Promise<void>),
    page: new ClipQueue(),
    /** Clip id -> its words, for what the page plays. */
    words: new Map<string, string>(),
    dropped: [] as string[],
  };
  const fetchFake = (async (_url: string, init: RequestInit) => {
    const input = String(JSON.parse(String(init.body)).input);
    r.speech.push(input);
    if (r.hold) await r.hold(input);
    const status = r.status(input);
    return status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false }),
    speech: { builtIn: null, files: fakeFiles() }, token: async () => "", lang: () => "id", quiet: () => r.quiet, telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => {
      r.frames.push(c);
      if (c.stop) return r.page.cut();
      r.words.set(c.id, c.text);
      if (!r.page.push(c, r.t) && !c.end) r.dropped.push(c.text);
    },
    nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {},
    now: () => r.t, claudeBin: "claude", model: "haiku", volume: () => 0, timing: { retryMs: 0, floorStepMs: 2 }, fetch: fetchFake, warm: () => void r.warmed++,
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }), probe: async () => ({ hidIdleMs: 0, locked: !computer, mediaAwake: false }),
    play: async () => {}, canPlay: () => computer,
    secrets: () => {
      r.asked++;
      return slowSecrets ? new Promise<string[]>((res) => void (unlock = r.asked === 1 ? () => res([]) : () => {})) : Promise.resolve([]);
    },
  });
  const openTab = () => host.handlers["voice.seen"]({ visible: true, audio: true });
  if (tab) await openTab();
  const v = createVoiceReplies({
    explicit: () => (r.recording ? undefined : host.explicit), token: async () => "", quiet: () => r.quiet || r.recording, known: () => true, setVoice: async () => {}, emit: () => {},
    file: join(dir, `replies-${files++}.json`), log: (l) => void r.log.push(l), now: () => r.t,
  });
  /** Until nothing new was made, sent or logged for a moment. */
  const settle = async () => {
    const seen = () => r.speech.length + r.frames.length + r.log.length;
    for (let calm = 0, last = seen(); calm < 5; ) {
      await Bun.sleep(3);
      calm = seen() === last ? calm + 1 : 0;
      last = seen();
    }
  };
  const ev = (id: string, e: object) => v.onEvent({ type: "ev", managerId: id, ev: e });
  const m = {
    owner: (text = "lanjut", id = "m1") => (v.ownerText(id, text, "web"), ev(id, { type: "user", uuid: "u", text })),
    auto: (text = REPORT, id = "m1") => ev(id, { type: "user", uuid: "u", text }),
    delta: (msgId: string, text: string, id = "m1") => ev(id, { type: "delta", msgId, kind: "text", text }),
    message: (msgId: string, text: string, id = "m1") => ev(id, { type: "message", msgId, text, toolUses: [] }),
    tool: (id = "m1") => ev(id, { type: "tool_result", toolUseId: "t", isError: false, preview: "ok" }),
    end: (over: object = {}, id = "m1") => ev(id, { type: "turn_end", subtype: "success", isError: false, ...over }),
    status: (status: string, manager: object = {}, id = "m1") => v.onEvent({ type: "status", managerId: id, status, manager }),
  };
  for (const id of ["m1", "m2"]) await v.handlers["voice.replies"]({ managerId: id, on: true, by: "owner" });
  /** The words sent so far, in order; an `end` frame shows as "END". */
  const sent = () => r.frames.map((f) => (f.stop ? "STOP" : f.end ? "END" : f.text));
  /** What the page would play now, in order. */
  const heard = () => {
    const out: string[] = [];
    for (let id = r.page.next(r.t); id !== null; id = r.page.next(r.t)) out.push(r.words.get(id)!);
    return out;
  };
  /** Time passes; the open page keeps saying that it is there. */
  const later = async (ms: number) => ((r.t += ms), void (await openTab()));
  /** Time passes in steps until nothing more is made: speech is made only a little ahead of what is heard. */
  const drain = async () => {
    await settle();
    for (let made = -1; made !== r.speech.length + r.frames.length; ) {
      made = r.speech.length + r.frames.length;
      await later(30_000);
      await settle();
    }
  };
  return Object.assign(r, { host, v, settle, drain, sent, heard, later, openTab, ev, ...m });
}

describe("one turn of work", () => {
  test("case 1: words before each tool call, which come without any delta, are read at once and in order; one end, only when the turn ends", async () => {
    const h = await rig();
    h.owner();
    h.message("a", "Saya baca dulu berkasnya.");
    await h.settle();
    expect(h.sent()).toEqual(["Saya baca dulu berkasnya."]); // not held back until the turn ends
    h.tool();
    h.message("b", "Sekarang saya jalankan tesnya.");
    await h.settle();
    h.tool();
    h.delta("c", "Semua tes ");
    h.delta("c", "sudah lulus.");
    h.message("c", "Semua tes sudah lulus.");
    await h.settle();
    expect(h.sent()).not.toContain("END"); // the microphone stays closed while the manager works
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["Saya baca dulu berkasnya.", "Sekarang saya jalankan tesnya.", "Semua tes sudah lulus.", "END"]);
    expect(new Set(h.frames.map((f) => f.turn)).size).toBe(1);
    expect(h.frames.map((f) => f.seq)).toEqual([0, 1, 2, 3]);
    expect(h.page.over("m1")).toBe(false);
    expect(h.heard()).toHaveLength(3);
    expect(h.page.over("m1")).toBe(true);
  });

  test("case 1, a real recording: streamed words, words that came as a thinking block, streamed words", async () => {
    const h = await rig();
    h.owner();
    const st = newMapState();
    const texts: string[] = [];
    for (const line of (await Bun.file(join(import.meta.dir, "fixtures/stream-json/real/narration.jsonl")).text()).split("\n").filter(Boolean)) {
      const e = mapLine(JSON.parse(line), st) as { type: string; text?: string } | null;
      if (!e) continue;
      if (e.type === "message" && e.text?.trim()) texts.push(e.text);
      h.ev("m1", e);
    }
    await h.drain();
    expect(texts).toHaveLength(3);
    const said = h.sent().filter((s) => s !== "END").join(" ");
    const places = texts.map((t) => {
      const opening = cleanForSpeech(t.trim().slice(0, 40), 200).replace(/\W+$/, "");
      expect(said.split(opening)).toHaveLength(2); // once
      return said.indexOf(opening);
    });
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(said).toContain("yang mengendap."); // to its last word
    expect(h.sent().filter((s) => s === "END")).toHaveLength(1);
  });

  test("case 2: a narration block and streamed text that share one msgId are both read, neither twice", async () => {
    for (const narrationFirst of [true, false]) {
      const h = await rig();
      h.owner();
      const narration = () => h.message("x", "Saya periksa dulu.");
      const streamed = () => (h.delta("x", "Hasilnya "), h.delta("x", "aman."), h.message("x", "Hasilnya aman."));
      if (narrationFirst) (narration(), streamed());
      else (streamed(), narration());
      narration(); // the same line again: a text is never read twice
      h.end();
      await h.settle();
      expect(h.sent()).toEqual([...(narrationFirst ? ["Saya periksa dulu.", "Hasilnya aman."] : ["Hasilnya aman.", "Saya periksa dulu."]), "END"]);
    }
  });

  test("case 2, joined: a message that holds more than what streamed has only the rest read", async () => {
    const h = await rig();
    h.owner();
    h.delta("x", "Bagian yang mengalir.");
    h.message("x", "Bagian yang mengalir.\n\nBagian yang tidak mengalir.");
    h.delta("x", "Bagian yang tidak mengalir."); // the held end of the line, released after the finished message
    h.message("y", "Pembuka tanpa aliran. Penutup lain.");
    h.end();
    await h.settle();
    expect(h.sent().filter((s) => s !== "END").join(" ")).toBe("Bagian yang mengalir. Bagian yang tidak mengalir. Pembuka tanpa aliran. Penutup lain.");
  });

  test("case 3: ten messages of 400 characters are all read, and one of 4,000 to its last word", async () => {
    const h = await rig();
    h.owner();
    const body = (i: number, len: number) => `Kabar ${i}. ${"kata ".repeat(len)}`.slice(0, len - 1).trimEnd() + ".";
    for (let i = 0; i < 10; i++) {
      const text = body(i, 400);
      if (i % 2) h.message(`s${i}`, text);
      else (h.delta(`s${i}`, text), h.message(`s${i}`, text));
      await h.settle();
      await h.later(text.length * SPOKEN_MS_PER_CHAR); // he hears it while the manager works on
    }
    const ten = h.sent().join(" ");
    for (let i = 0; i < 10; i++) expect(ten).toContain(`Kabar ${i}.`);
    expect(ten.length).toBeGreaterThan(3900);
    const before = h.frames.length;
    h.message("long", body(99, 4000));
    await h.drain();
    const long = h.frames.slice(before).reduce((n, f) => n + f.text.length, 0);
    expect(long).toBeGreaterThan(3900); // 1,500 until T-2345
    h.message("after", "Kabar sesudahnya.");
    h.end();
    await h.drain();
    expect(h.sent().slice(-2)).toEqual(["Kabar sesudahnya.", "END"]); // the last words of a turn, however much is ahead
    expect(h.log).toEqual([]);
  });

  test("case 4: a chunk the engine fails on silences the rest of that message only", async () => {
    const h = await rig();
    h.status = (input) => (input.includes("rusak") ? 400 : 200);
    h.owner();
    const s = (w: string) => `${w} ${"kata ".repeat(18)}selesai.`;
    h.message("a", [s("Awal"), s("rusak"), s("Sisa")].join(" "));
    h.message("b", "Pesan berikutnya.");
    h.end();
    await h.settle();
    const words = h.sent().join(" ");
    expect(words).toContain("Awal");
    expect(words).not.toContain("Sisa");
    expect(h.sent().slice(-2)).toEqual(["Pesan berikutnya.", "END"]);
    expect(h.heard().at(-1)).toBe("Pesan berikutnya."); // no gap in the order holds it back
  });

  test("case 5: no page open at the first message, one open at the second: the second is read, the first is one log line without its words", async () => {
    const h = await rig({ tab: false });
    h.owner();
    h.message("a", "Pesan rahasia pertama.");
    await h.settle();
    expect(h.sent()).toEqual([]);
    expect(h.log).toHaveLength(1);
    expect(h.log[0]).toContain("m1");
    expect(h.log[0]).toContain("no open dashboard tab");
    expect(h.log[0]).not.toContain("rahasia");
    await h.openTab();
    h.message("b", "Pesan kedua.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["Pesan kedua.", "END"]);
    expect(h.log).toHaveLength(1);
  });
});

describe("what comes while something is read", () => {
  test("case 6: an automatic turn begins and speaks while his answer is read: the answer finishes, then the new words come; the page drops nothing", async () => {
    const h = await rig();
    h.owner();
    h.message("a", "Ini jawaban untukmu. " + "kata ".repeat(40) + "akhir jawaban.");
    h.end();
    h.auto();
    h.message("b", "Pekerja sudah selesai.");
    h.end();
    await h.settle();
    const words = h.sent();
    expect(words.at(-4)).toEndWith("akhir jawaban.");
    expect(words.slice(-3)).toEqual(["END", "Pekerja sudah selesai.", "END"]);
    expect(h.dropped).toEqual([]);
    const heard = h.heard();
    expect(heard[0]).toStartWith("Ini jawaban untukmu.");
    expect(heard.at(-1)).toBe("Pekerja sudah selesai.");
    const [answer, later] = [h.frames[0]!, h.frames.at(-1)!];
    expect(answer.follows).toBeUndefined();
    expect(later).toMatchObject({ follows: true });
    expect(later.turn).not.toBe(answer.turn);
  });

  test("case 6, mid-work: a report or a forwarded message inside a running turn does not cut it", async () => {
    const h = await rig();
    h.owner();
    h.delta("a", "Kalimat pertama saya. Kalimat");
    h.auto();
    h.auto(`${FORWARDED_LABEL}\nhalo`);
    h.delta("a", " kedua saya.");
    h.message("a", "Kalimat pertama saya. Kalimat kedua saya.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["Kalimat pertama saya.", "Kalimat kedua saya.", "END"]);
  });

  test("case 7: he writes, in the dashboard or on Telegram: the old reading stops, only the new answer is heard", async () => {
    for (const telegram of [false, true]) {
      const h = await rig();
      let free = () => {};
      h.hold = (input) => (input.includes("lama dua") ? new Promise<void>((res) => (free = res)) : Promise.resolve());
      h.owner();
      h.message("a", "Bagian lama satu.");
      h.message("b", "Bagian lama dua.");
      h.message("c", "Bagian lama tiga.");
      h.end();
      await h.settle();
      if (telegram) (h.v.ownerText("m1", "stop", "telegram"), h.ev("m1", { type: "user", uuid: "u2", text: `${TELEGRAM_LABEL}\nstop` }));
      else h.owner("ganti");
      h.message("d", "Jawaban baru.");
      h.end();
      free();
      await h.settle();
      expect(h.speech.join(" ")).not.toContain("tiga");
      // One stop frame, and no end frame of the old turn: the pages have let go of it.
      expect(h.sent()).toEqual(["Bagian lama satu.", "STOP", ...(telegram ? [] : ["Jawaban baru.", "END"])]);
      expect(h.heard()).toEqual(telegram ? [] : ["Jawaban baru."]);
      const cut = "Bagian lama satu.Bagian lama dua.Bagian lama tiga.".length;
      expect(h.log.filter((l) => l.includes("new message"))).toEqual([`voice replies: m1 ${cut} characters not read aloud: he wrote a new message`]);
    }
  });

  test("clips a page already has stop the moment he writes, before any new answer; the rest of that message is not read", async () => {
    const h = await rig();
    h.owner();
    h.message("a", LONG(1));
    h.end();
    h.auto();
    h.message("b", "Kabar pekerja.");
    h.delta("c", "Kalimat yang masih ");
    await h.settle();
    expect(h.page.pending()).toBe(true);
    h.owner("sudah, cukup");
    expect(h.sent().at(-1)).toBe("STOP"); // at once
    expect(h.heard()).toEqual([]);
    h.delta("c", "ditulis. Dan seterusnya.");
    h.message("c", "Kalimat yang masih ditulis. Dan seterusnya.");
    await h.settle();
    expect(h.sent().at(-1)).toBe("STOP");
  });

  test("his interrupt, an exit, a stop by him and voice replies off end the report of an earlier turn and what waits behind it", async () => {
    for (const how of ["interrupt", "exit", "off", "suspended by him"] as const) {
      const h = await rig();
      h.owner();
      h.message("a", LONG(1));
      h.end();
      h.auto();
      h.message("b", "Kabar pekerja.");
      await h.settle();
      if (how === "interrupt") h.end({ subtype: "interrupted", cut: { by: "owner" } });
      if (how === "exit") h.status("exited");
      if (how === "suspended by him") h.status("suspended", { exit: { reason: "owner" } });
      if (how === "off") await h.v.handlers["voice.replies"]({ managerId: "m1", on: false, by: "owner" });
      await h.settle();
      expect([how, h.sent().at(-1), h.heard()]).toEqual([how, "STOP", []]);
      expect(h.log.filter((l) => l.includes("not read aloud"))).not.toEqual([]);
      expect(h.log.join()).not.toContain("Kabar");
    }
  });

  test("nothing else ends a report: an error end, an interrupt that is not his, a suspend by the host, a report, a manager's own speak", async () => {
    for (const how of ["error", "interrupt", "suspended", "report", "speak"] as const) {
      const h = await rig();
      h.owner();
      h.message("a", LONG(1));
      if (how === "error") h.end({ subtype: "error", isError: true });
      if (how === "interrupt") h.end({ subtype: "interrupted", cut: { by: "worker" } });
      if (how === "suspended") h.status("suspended", { exit: { reason: "idle" } });
      if (how === "report") h.auto();
      if (how === "speak") void h.v.handlers["voice.speak"]({ managerId: "m1", text: "Halo." });
      await h.drain();
      expect([how, h.sent().join(" ").includes("akhir 1."), h.sent().includes("STOP")]).toEqual([how, true, false]);
      expect(h.log).toEqual([]);
    }
  });

  test("case 8: another manager's reply cuts in with the bridge; the first one's next message is read again, as a turn the page takes", async () => {
    const h = await rig();
    h.owner();
    h.message("a", "Saya mulai bekerja.");
    await h.settle();
    h.auto(REPORT, "m2");
    h.message("z", "Kabar dari yang lain.", "m2");
    h.end({}, "m2");
    await h.settle();
    expect(h.sent()).toEqual(["Saya mulai bekerja.", `${BRIDGE.id} Kabar dari yang lain.`, "END"]);
    expect(h.heard()).toEqual([`${BRIDGE.id} Kabar dari yang lain.`]);
    await h.later(60_000); // he has heard it out
    h.message("b", "Saya sudah selesai.");
    h.end();
    await h.settle();
    expect(h.heard()).toEqual(["Saya sudah selesai."]);
    expect(h.dropped).toEqual([]);
  });

  test("case 9: Stop with one turn read and one waiting ends both; late clips of both are ignored", async () => {
    const h = await rig();
    const free: (() => void)[] = [];
    h.owner();
    h.message("a", "Jawaban satu.");
    h.end();
    await h.settle();
    h.hold = () => new Promise<void>((res) => void free.push(res));
    h.auto();
    h.message("b", "Kabar dua. " + "kata ".repeat(60) + "akhir.");
    await h.settle();
    expect(await h.host.handlers["voice.stop"]()).toEqual({ stopped: true });
    h.end();
    h.hold = null;
    for (const f of free) f();
    await h.settle();
    expect(h.sent()).toEqual(["Jawaban satu.", "END", "STOP"]);
    expect(h.heard()).toEqual([]);
    expect(h.speech).toHaveLength(2); // nothing more is made either
  });

  test("case 10: with minutes of speech still ahead a short note in the middle is read too, with no log line", async () => {
    const h = await rig();
    h.owner();
    for (let i = 0; i < 3; i++) (h.message(`a${i}`, LONG(i)), await h.settle());
    h.message("note", "Catatan kecil.");
    h.message("last", "Yang terakhir.");
    h.end();
    await h.drain();
    const heard = h.heard().join(" ");
    for (const w of ["akhir 0.", "akhir 1.", "akhir 2.", "Catatan kecil.", "Yang terakhir."]) expect(heard).toContain(w);
    expect(heard).not.toContain(BRIDGE.id);
    expect(h.log).toEqual([]);
    expect(h.sent().filter((s) => s === "END")).toHaveLength(1);
  });

  test("case 10, a later turn waits behind the report, however long that is, and its short last message is read", async () => {
    const h = await rig();
    h.owner();
    for (let i = 0; i < 3; i++) (h.message(`a${i}`, LONG(i)), await h.settle());
    h.end();
    h.auto();
    h.message("b", "Kabar terbaru.");
    h.end();
    await h.drain();
    const heard = h.heard();
    expect(heard.join(" ")).toContain("akhir 2.");
    expect(heard.at(-1)).toBe("Kabar terbaru.");
    expect(h.log).toEqual([]);
  });

  test("another manager waits for the end of a report, without the bridge; Stop ends the waiting one as well", async () => {
    for (const stop of [false, true]) {
      const h = await rig();
      h.owner();
      h.message("a", LONG(1));
      h.end();
      await h.drain();
      h.auto(REPORT, "m2");
      h.message("z", "Kabar dari yang lain.", "m2");
      h.end({}, "m2");
      await h.settle();
      expect(h.sent().join(" ")).not.toContain("yang lain");
      if (stop) await h.host.handlers["voice.stop"]();
      else expect(h.heard().join(" ")).toContain("akhir 1.");
      await h.later(LONG(1).length * SPOKEN_MS_PER_CHAR + 1000);
      await h.settle();
      expect(h.heard()).toEqual(stop ? [] : ["Kabar dari yang lain."]);
      expect(h.sent().includes("STOP")).toBe(stop);
    }
  });

  test("a report of 20,000 characters, more than 60 pieces: after a pause of 20 minutes every piece is still there; what is over the limit is logged", async () => {
    const h = await rig();
    h.owner();
    const report = Array.from({ length: 420 }, (_, i) => `Baris nomor ${i} dari laporan panjang ini, tentang hal ${i}.`).join(" ");
    expect(report.length).toBeGreaterThan(20_000);
    h.message("a", report);
    h.end();
    await h.drain();
    const pieces = h.frames.filter((f) => !f.end);
    expect(pieces.length).toBeGreaterThan(60);
    const read = pieces.reduce((n, f) => n + f.text.length, 0);
    expect(read).toBeGreaterThan(19_700);
    expect(read).toBeLessThanOrEqual(20_000);
    await h.later(20 * 60_000);
    expect(h.heard()).toHaveLength(pieces.length);
    expect(pieces.every((f) => h.host.clip(f.id) !== null)).toBe(true);
    expect(h.log).toHaveLength(1);
    expect(h.log[0]).toContain("it is longer than 20000 characters");
  });

  test("the same finished message coming again after its turn is over is not read again", async () => {
    const h = await rig();
    h.owner();
    h.delta("a", "Sudah selesai semua.");
    h.end();
    h.message("a", "Sudah selesai semua."); // late, and once more
    h.auto();
    h.message("a", "Sudah selesai semua.");
    h.message("b", "Kabar baru.");
    h.end();
    await h.settle();
    expect(h.sent().filter((s) => s !== "END")).toEqual(["Sudah selesai semua.", "Kabar baru."]);
  });
});

describe("before the first words", () => {
  test("the voice and the masks are loaded when he writes and at the first text, so a slow keychain holds up no reply", async () => {
    const h = await rig({ slowSecrets: true });
    expect([h.warmed, h.asked]).toEqual([0, 0]);
    h.owner();
    expect(h.warmed).toBeGreaterThan(0);
    expect(h.asked).toBe(1);
    h.unlock();
    await Bun.sleep(1);
    await h.later(2 * 60_000); // old enough to be read anew: the reply uses the last ones meanwhile
    const before = h.warmed;
    h.message("a", "Kata pertama.");
    await Bun.sleep(20);
    expect(h.warmed).toBeGreaterThan(before);
    expect(h.asked).toBe(2);
    expect(h.speech).toEqual(["Kata pertama."]);
  });

  test("voice replies off: nothing is loaded", async () => {
    const h = await rig();
    await h.v.handlers["voice.replies"]({ managerId: "m1", on: false, by: "owner" });
    h.owner();
    h.message("a", "Kata pertama.");
    await h.settle();
    expect([h.warmed, h.asked]).toEqual([0, 0]);
  });
});

describe("case 11: silent as before", () => {
  const one = async (h: Awaited<ReturnType<typeof rig>>, text = "Kata rahasia.") => (h.message("a", text), h.end(), await h.settle());

  test("voice replies off: nothing, and no log line", async () => {
    const h = await rig();
    await h.v.handlers["voice.replies"]({ managerId: "m1", on: false, by: "owner" });
    h.owner("halo");
    await one(h);
    expect([h.sent(), h.log]).toEqual([[], []]);
  });

  test("quiet hours and a recording: one log line per message, never its words", async () => {
    const h = await rig();
    h.quiet = true;
    h.auto();
    h.delta("a", "Kata rahasia.");
    await one(h);
    h.quiet = false;
    h.recording = true;
    h.owner();
    h.message("b", "Kata rahasia."); // another message: the same one again would not be read anyway
    h.end();
    await h.settle();
    expect(h.sent()).toEqual([]);
    expect(h.log).toHaveLength(2);
    expect(h.log[0]).toContain("quiet hours");
    expect(h.log[1]).toContain("recorded");
    expect(h.log.join()).not.toContain("rahasia");
  });

  test("an empty message says and logs nothing; one with only a code block is silent and cuts nobody", async () => {
    const h = await rig();
    h.auto(REPORT, "m2");
    h.message("z", "Kabar dari yang lain.", "m2");
    await h.settle();
    h.owner();
    h.message("e", "  ");
    await h.settle();
    expect(h.log).toEqual([]);
    await one(h, "```ts\nconst rahasia = 1;\n```");
    expect(h.sent()).toEqual(["Kabar dari yang lain."]);
    expect(h.log).toHaveLength(1);
    expect(h.log[0]).toContain("nothing in it can be read out");
  });

  test("voice replies turned off while reading: what is left is not read", async () => {
    const h = await rig();
    h.owner();
    h.delta("a", "Kalimat pertama saya. ");
    await h.settle();
    h.owner("pakai teks");
    h.delta("a", "Kalimat kedua saya. ");
    h.message("a", "Kalimat pertama saya. Kalimat kedua saya.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["Kalimat pertama saya.", "STOP"]); // also what the page has stops
  });
});

describe("speech is made only a little ahead of what is heard", () => {
  /** About 15,000 characters: close to 20 minutes of speech. */
  const ANSWER = Array.from({ length: 300 }, (_, i) => `Baris nomor ${i} dari jawaban panjang ini.`).join(" ");
  const pieces = (h: Awaited<ReturnType<typeof rig>>) => h.frames.filter((f) => !f.end && !f.stop);
  const seconds = (h: Awaited<ReturnType<typeof rig>>) => (pieces(h).reduce((n, f) => n + f.text.length, 0) * SPOKEN_MS_PER_CHAR) / 1000;
  const begin = async () => {
    const h = await rig();
    h.owner();
    h.message("a", ANSWER);
    h.end();
    await h.settle();
    return h;
  };

  test("a long answer: about a minute at first, about 30 s more after 30 s, every piece once and in order, then one end", async () => {
    const h = await begin();
    const first = seconds(h);
    expect(first).toBeGreaterThan(55);
    expect(first).toBeLessThan(90);
    await h.later(30_000);
    await h.settle();
    expect(seconds(h) - first).toBeGreaterThan(20);
    expect(seconds(h) - first).toBeLessThan(45);
    await h.drain();
    expect(pieces(h).map((f) => f.text).join(" ")).toBe(ANSWER);
    expect(pieces(h).map((f) => f.seq)).toEqual(pieces(h).map((_, i) => i));
    expect(h.sent().filter((s) => s === "END")).toHaveLength(1);
    expect(h.sent().at(-1)).toBe("END");
  });

  test("Stop, a new message of his, or voice replies off while it waits: nothing more is made or sent", async () => {
    for (const how of ["stop", "message", "off"] as const) {
      const h = await begin();
      const made = h.speech.length;
      if (how === "stop") await h.host.handlers["voice.stop"]();
      if (how === "message") h.owner("cukup");
      if (how === "off") await h.v.handlers["voice.replies"]({ managerId: "m1", on: false, by: "owner" });
      await h.drain();
      expect([how, h.speech.length, h.sent().at(-1)]).toEqual([how, made, "STOP"]);
    }
  });

  test("another manager's reply that comes while it waits is heard after the whole answer", async () => {
    const h = await begin();
    h.auto(REPORT, "m2");
    h.message("z", "Kabar dari yang lain.", "m2");
    h.end({}, "m2");
    await h.drain();
    await h.later(5 * 60_000);
    await h.settle();
    const words = h.sent().filter((s) => s !== "END");
    expect(words.at(-1)).toBe("Kabar dari yang lain.");
    expect(words.slice(0, -1).join(" ")).toBe(ANSWER);
  });

  test("another manager is not held up by the wait: speak still plays", async () => {
    const h = await begin();
    h.owner("halo", "m2");
    expect(await h.v.handlers["voice.speak"]({ managerId: "m2", text: "Selingan." })).toMatchObject({ spoken: true });
  });

  test("this computer plays: no waiting, all is spoken with the clock still", async () => {
    const h = await rig({ tab: false, computer: true });
    h.owner();
    h.message("a", ANSWER);
    h.end();
    await h.settle();
    // what is played has its numbers written out, so the sentences are counted
    expect(h.speech.join(" ").split("dari jawaban panjang ini.")).toHaveLength(301);
  });
});

/** A WAV header and `ms` of silence at 8,000 bytes a second. */
const wav = (ms: number) => {
  const data = ms * 8;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF");
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt32LE(8000, 28);
  b.write("data", 36);
  b.writeUInt32LE(data, 40);
  return new Uint8Array(b);
};

test("a WAV clip's length comes from its bytes; any other or a damaged clip gives none", () => {
  expect(clipMs(wav(2000))).toBe(2000);
  expect(clipMs(wav(2000).subarray(0, 44 + 8000))).toBe(1000); // less data than it declares
  for (const bad of [new Uint8Array([1, 2, 3]), new Uint8Array(), wav(2000).subarray(0, 30), wav(0)]) expect(clipMs(bad)).toBeNull();
});

test("speech ahead is counted by a clip's real length when it is known, else from its words", () => {
  const floor = new ReplyFloor(() => 0);
  floor.take("t", () => {}, "m1");
  floor.sent("t", 100, clipMs(wav(2000)));
  expect(floor.ahead("m1")).toBe(2000);
  floor.sent("t", 100);
  expect(floor.ahead("m1")).toBe(2000 + 100 * SPOKEN_MS_PER_CHAR);
});

test("the hourly guard counts each message read, so one long turn cannot speak without end", async () => {
  const h = await rig();
  h.owner();
  for (let i = 0; i <= EXPLICIT_PER_HOUR; i++) {
    h.message(`s${i}`, `Kabar ${i}.`);
    if (i % 50 === 49) (await h.settle(), await h.later(60_000));
  }
  await h.settle();
  expect(h.frames).toHaveLength(EXPLICIT_PER_HOUR);
  expect(h.log).toHaveLength(1);
  expect(h.log[0]).toContain("hourly");
});
