import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfigSync } from "../src/config/config.store.ts";
import { appendPart, finishRecording, finishStale, readRecording, recordingsRoot, setPaused, stagePart, startRecording, updateRecording } from "../src/notes/notes.rec.store.ts";
import { clockOf, dropRepeated, fullText, priceNow, type RecTextDeps, textLines, writeText } from "../src/notes/notes.rec.text.ts";
import { REC_IDLE_MS, REC_RETRY_MAX, REC_START_FREE_BYTES, type RecCut, type RecSegment } from "../src/notes/notes.rec.types.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { statsOf } from "../src/speech/speech.rank.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOTE = "0a1b2c3d4e5f";
const MIME = "audio/webm;codecs=opus";
const T0 = new Date(2026, 11, 22, 14, 0, 0).getTime();
const SEG_MS = 36_000;
/** gpt-transcribe: $0.27 per hour. */
const SEG_USD = (0.27 * SEG_MS) / 3_600_000;
const plenty = () => REC_START_FREE_BYTES * 10;

let t: number;
let rows: UsageRow[];
let logs: string[];
/** The audio of every transcription call, in order of arrival. */
let sent: string[];
let forms: FormData[];
let answer: (audio: string) => Response | Promise<Response>;
let keys: Record<string, string>;
let speech: Record<string, unknown>;
let active: number;
let peak: number;
let health: SpeechHealth;

const heard = (text: string) => Response.json({ text });
const refuse = (status: number) => () => new Response("no", { status });

/** Stands for the provider: its model list and its transcription route; nothing leaves the test. */
const fakeFetch = (async (url: string, init: RequestInit) => {
  if (!url.endsWith("/audio/transcriptions")) return Response.json({ data: [{ id: "gpt-transcribe" }] });
  const form = init.body as FormData;
  const audio = await (form.get("file") as File).text();
  forms.push(form);
  sent.push(audio);
  peak = Math.max(peak, ++active);
  try {
    await Bun.sleep(1);
    return await answer(audio);
  } finally {
    active--;
  }
}) as unknown as typeof fetch;

const deps = (o: Partial<RecTextDeps> = {}): RecTextDeps => ({
  config: () => ({ ...loadConfigSync(), speech } as unknown as Config), key: async (id) => keys[id] ?? null, health, usage: (r) => void rows.push(r),
  rows: async (since) => rows.filter((r) => Date.parse(r.at) >= since), log: (l) => logs.push(l), fetch: fakeFetch, now: () => t, ...o,
});

const send = (seg: number, part: number, text: string, cut?: RecCut) =>
  appendPart({ note: NOTE, seg, part, at: T0 + (seg - 1) * SEG_MS, ms: SEG_MS, mime: MIME, staged: stagePart(Buffer.from(text)), cut }, () => "writing", t, plenty);
/** An ended recording whose segments hold these bytes. */
function recorded(...audio: string[]) {
  startRecording({ note: NOTE, project: "_global" }, t, plenty);
  audio.forEach((a, i) => send(i + 1, 1, a, "pause"));
  return finishRecording(NOTE, () => "writing", t);
}
const segs = () => readRecording(NOTE).segs;
const texts = () => segs().map((s) => s.text);

beforeEach(() => {
  t = T0;
  rows = [];
  logs = [];
  sent = [];
  forms = [];
  answer = (a) => heard(`Kata ${a}`);
  keys = { openai: "test-openai" };
  speech = { auto: false, listen: ["openai"], baseUrls: { openai: "http://127.0.0.1:9/v1" } }; // the test guard refuses any other host, also with a fake fetch
  active = peak = 0;
  health = new SpeechHealth(() => t);
});

describe("writing the text", () => {
  test("two segments at a time, each stored at once and in its own place", async () => {
    let storedMeanwhile: (string | null)[] = [];
    answer = async (a) => {
      if (a === "s1") await Bun.sleep(30); // the first is the slowest
      if (a === "s4") storedMeanwhile = texts();
      return heard(`Kata ${a}`);
    };
    expect(await writeText(recorded("s1", "s2", "s3", "s4"), deps())).toEqual({ state: "done" });
    expect(peak).toBe(2);
    expect(storedMeanwhile).toEqual([null, "Kata s2", "Kata s3", null]);
    expect(texts()).toEqual(["Kata s1", "Kata s2", "Kata s3", "Kata s4"]);
    for (const s of segs()) expect(s).toMatchObject({ state: "done", tries: 0 });
    expect(segs()[0]!.usd).toBeCloseTo(SEG_USD, 9);
  });

  test("this computer gets 435 s for a part of ten minutes, for free", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    const limit = spyOn(AbortSignal, "timeout");
    try {
      speech = { auto: false, listen: ["local"] };
      keys = { local: "none" };
      startRecording({ note: NOTE, project: "_global" }, t, plenty);
      appendPart({ note: NOTE, seg: 1, part: 1, at: T0, ms: 600_000, mime: MIME, staged: stagePart(Buffer.from("s1")), cut: "pause" }, () => "writing", t, plenty);
      expect(await writeText(finishRecording(NOTE, () => "writing", t), deps())).toEqual({ state: "done" });
      expect(limit.mock.calls).toEqual([[435_000]]);
      expect(forms.map((f) => f.get("language"))).toEqual(["id"]);
      expect(segs()).toMatchObject([{ state: "done", usd: 0 }]);
    } finally {
      limit.mockRestore();
      process.env.CM_LOCAL_SPEECH = "off";
    }
  });

  test("Custom with a key and a model but no address promises no price and is asked nothing", async () => {
    speech = { auto: false, listen: ["server"], models: { "server.listen": "whisper-1" } };
    keys = { server: "test-server" };
    expect(await priceNow(deps())).toBeNull();
    await writeText(recorded("s1"), deps());
    expect(sent).toEqual([]);
    expect(segs()[0]!.state).not.toBe("done");
  });

  test("no language is sent", async () => {
    await writeText(recorded("s1"), deps());
    expect([...forms[0]!.keys()].filter((k) => k.startsWith("language"))).toEqual([]);
    expect(forms[0]!.get("model")).toBe("gpt-transcribe");
  });

  test("a segment of noise is silent and its cost is kept", async () => {
    answer = () => heard("[Music] ♪");
    expect(await writeText(recorded("s1"), deps())).toEqual({ state: "done" });
    expect(segs()[0]).toMatchObject({ state: "silent", text: null });
    expect(segs()[0]!.usd).toBeCloseTo(SEG_USD, 9);
  });

  test("answers at the edge of a segment stay; a segment with only a phantom sentence is silent", async () => {
    const spoken: Record<string, string> = { s1: "Jadi rilis Jumat? Ya.", s2: "Oke. Lanjut ke anggaran. Terima kasih.", s3: "Terima kasih telah menonton.", s4: "Ya." };
    answer = (a) => heard(spoken[a]!);
    expect(await writeText(recorded("s1", "s2", "s3", "s4"), deps())).toEqual({ state: "done" });
    expect(texts()).toEqual([spoken.s1!, spoken.s2!, null, spoken.s4!]);
    expect(segs()[2]!.state).toBe("silent");
  });

  test("one failing segment doesn't stop the others, and the next round sends only that one", async () => {
    answer = (a) => (a === "s2" ? refuse(500)() : heard(`Kata ${a}`));
    const rec = recorded("s1", "s2", "s3", "s4");
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "retry" });
    expect(texts()).toEqual(["Kata s1", null, "Kata s3", "Kata s4"]);
    expect(segs()[1]).toMatchObject({ state: "new", tries: 1 });
    sent = [];
    answer = (a) => heard(`Kata ${a}`);
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(sent).toEqual(["s2"]);
    expect(rows.filter((r) => r.ok)).toHaveLength(4);
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(sent).toEqual(["s2"]);
  });

  test("two calls at once pay for each segment once", async () => {
    const rec = recorded("s1", "s2", "s3");
    expect(await Promise.all([writeText(rec, deps()), writeText(rec, deps())])).toEqual([{ state: "done" }, { state: "done" }]);
    expect(sent.toSorted()).toEqual(["s1", "s2", "s3"]);
  });

  test("audio nobody can read is given up after three tries, a missing file at once", async () => {
    answer = refuse(400);
    const rec = recorded("s1", "s2");
    rmSync(join(recordingsRoot(), NOTE, "0002.webm"));
    for (const tries of [1, 2]) {
      expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "retry" });
      expect(segs()[0]).toMatchObject({ state: "new", tries });
      expect(segs()[1]!.state).toBe("failed");
    }
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(segs()[0]).toMatchObject({ state: "failed", text: null });
  });
});

describe("a recording that goes on", () => {
  /** An ended-by-silence recording: a late part reopens it. */
  function idle(...audio: string[]) {
    startRecording({ note: NOTE, project: "_global" }, t, plenty);
    audio.forEach((a, i) => send(i + 1, 1, a, i < audio.length - 1 ? "pause" : undefined));
    t += REC_IDLE_MS;
    return finishStale(() => "writing", t, 0, () => undefined)!;
  }

  test("stops the work; what was heard of finished segments stays, the grown one is written again", async () => {
    const rec = idle("s1", "s2", "s3");
    send(3, 1, "s3"); // a repeat does not reopen it
    let reopened = false;
    answer = (a) => {
      if (!reopened) {
        reopened = true;
        send(3, 2, "+more", "end");
      }
      return heard(`Kata ${a}`);
    };
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "retry" });
    expect(sent.toSorted()).toEqual(["s1", "s2"]);
    expect(readRecording(NOTE)).toMatchObject({ state: "recording", why: null });
    expect(texts()).toEqual(["Kata s1", "Kata s2", null]);
    finishRecording(NOTE, () => "writing", t);
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(sent.toSorted()).toEqual(["s1", "s2", "s3+more"]);
  });

  test("a text of the shorter segment is not stored; it is written again in the same round", async () => {
    const rec = idle("s1");
    answer = (a) => {
      if (a === "s1") {
        send(1, 2, "+more", "end");
        finishRecording(NOTE, () => "writing", t);
      }
      return heard(`Kata ${a}`);
    };
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(sent).toEqual(["s1", "s1+more"]);
    expect(texts()).toEqual(["Kata s1+more"]);
  });

  test("a failure after it was reopened changes nothing", async () => {
    const rec = idle("s1");
    answer = () => {
      setPaused(NOTE, false, t);
      return refuse(500)();
    };
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "retry" });
    expect(readRecording(NOTE).state).toBe("recording");
    expect(segs()[0]).toMatchObject({ state: "new", tries: 0 });
  });
});

describe("waiting", () => {
  test("without a key nothing is sent and no try is used; it starts once a key is there", async () => {
    keys = {};
    const rec = recorded("s1");
    for (let i = 0; i < REC_RETRY_MAX + 2; i++) expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "no-key" });
    expect(sent).toEqual([]);
    expect(segs()[0]).toMatchObject({ state: "new", tries: 0 });
    keys = { openai: "test-openai" };
    updateRecording(NOTE, ["writing"], (r) => { r.state = "waiting"; });
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
  });

  test("a refused key counts as none, until it is replaced", async () => {
    answer = refuse(401);
    const rec = recorded("s1", "s2", "s3");
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "no-key" });
    const asked = sent.length;
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "no-key" });
    expect(sent).toHaveLength(asked);
    expect(segs().map((s) => s.tries)).toEqual([0, 0, 0]);
    keys = { openai: "test-openai-2" };
    answer = (a) => heard(`Kata ${a}`);
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
  });

  test("a provider that is down gets a few calls per round, and after the last round every segment is given up", async () => {
    answer = refuse(503);
    const rec = recorded(...Array.from({ length: 10 }, (_, i) => `s${i}`));
    for (let i = 0; i < REC_RETRY_MAX; i++) {
      expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "retry" });
      t += 5 * 60_000;
    }
    expect(sent.length).toBeLessThanOrEqual(3 * REC_RETRY_MAX);
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(segs().every((s) => s.state === "failed")).toBe(true);
  });

  test("bad segments at the start don't hold back the rest", async () => {
    answer = (a) => (["s0", "s1", "s2"].includes(a) ? refuse(500)() : heard(`Kata ${a}`));
    const rec = recorded("s0", "s1", "s2", "s3", "s4", "s5");
    await writeText(rec, deps());
    t += 5 * 60_000;
    await writeText(rec, deps());
    expect(texts().slice(3)).toEqual(["Kata s3", "Kata s4", "Kata s5"]);
  });

  test("at the monthly cap it waits; overCap goes on", async () => {
    speech.monthlyCapUsd = 2.5 * SEG_USD;
    rows.push({ at: new Date(t).toISOString(), id: "openai", role: "live", ok: true, usd: SEG_USD }, { at: new Date(t).toISOString(), id: "openai", role: "listen", ok: true, usd: 50 });
    const rec = recorded("s1", "s2", "s3", "s4", "s5", "s6");
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "cap" });
    const n = sent.length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(3); // the other segment under way still ends
    expect(await writeText(rec, deps())).toEqual({ state: "waiting", why: "cap" });
    expect(sent).toHaveLength(n);
    expect(segs().every((s) => s.tries === 0)).toBe(true);
    updateRecording(NOTE, ["writing"], (r) => { r.overCap = true; });
    expect(await writeText(rec, deps())).toEqual({ state: "done" });
    expect(sent).toHaveLength(6);
  });

  describe("this computer and the monthly cap", () => {
    const urls: string[] = [];
    const spy = ((url: string, init: RequestInit) => (urls.push(url), fakeFetch(url, init))) as unknown as typeof fetch;
    const files = (here: () => boolean, started: string[] = []): LocalFiles => ({ here: (role, lang) => role === "listen" && lang !== "en" && here(), fetch: (_role, lang) => void started.push(lang), state: () => ({ state: "missing", done: 0, total: 1 }) });
    beforeEach(() => {
      process.env.CM_LOCAL_SPEECH = "on";
      urls.length = 0;
      speech = { auto: false, listen: ["openai", "local"], baseUrls: { openai: "http://127.0.0.1:9/v1" }, monthlyCapUsd: SEG_USD };
    });
    afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
    const spent = () => void rows.push({ at: new Date(t).toISOString(), id: "openai", role: "live", ok: true, usd: SEG_USD });

    test("at the cap it goes on alone, for free, and nobody else is asked", async () => {
      spent();
      expect(await writeText(recorded("s1", "s2", "s3"), deps({ fetch: spy, files: files(() => true) }))).toEqual({ state: "done" });
      expect(urls).toEqual(Array.from({ length: 3 }, () => `${LOCAL_BASE}/audio/transcriptions`));
      expect(segs()).toMatchObject([{ usd: 0 }, { usd: 0 }, { usd: 0 }]);
    });

    test("at the cap without its files it waits as before, and they start to come", async () => {
      spent();
      const started: string[] = [];
      expect(await writeText(recorded("s1"), deps({ fetch: spy, files: files(() => false, started) }))).toEqual({ state: "waiting", why: "cap" });
      expect([urls, started.includes("id"), segs()[0]!.tries]).toEqual([[], true, 0]);
    });

    test("at the cap a part it can't read is kept for the others", async () => {
      spent();
      answer = (a) => (a === "s1" ? refuse(415)() : heard(`Kata ${a}`));
      expect(await writeText(recorded("s1", "s2"), deps({ fetch: spy, files: files(() => true) }))).toEqual({ state: "waiting", why: "cap" });
      expect(segs()).toMatchObject([{ state: "new", tries: 0 }, { state: "done" }]);
    });

    test("files still on their way are no try of the part", async () => {
      speech = { auto: false, listen: ["local"] };
      answer = refuse(503);
      const rec = recorded("s1");
      for (let i = 0; i < REC_RETRY_MAX + 2; i++) expect(await writeText(rec, deps({ fetch: spy, files: files(() => false) }))).toEqual({ state: "waiting", why: "retry" });
      expect(segs()).toMatchObject([{ state: "new", tries: 0 }]);
    });
  });

  test("a stopping host starts no further segment", async () => {
    const stop = new AbortController();
    answer = (a) => { stop.abort(); return heard(`Kata ${a}`); };
    expect(await writeText(recorded("s1", "s2", "s3", "s4"), deps({ signal: stop.signal }))).toEqual({ state: "waiting", why: "retry" });
    expect(texts()).toEqual(["Kata s1", "Kata s2", null, null]);
  });

  test("an unreadable config is reported, not thrown", async () => {
    expect(await writeText(recorded("s1"), deps({ config: () => { throw new Error("config.json: broken"); } }))).toEqual({ state: "waiting", why: "retry" });
    expect(logs.join("\n")).toContain("config.json: broken");
  });
});

test("usage rows carry the real cost and don't rank ordinary listening; logs hold no text", async () => {
  await writeText(recorded("s1"), deps());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ role: "listen", ok: true, rec: true, model: "gpt-transcribe", seconds: SEG_MS / 1000 });
  expect(rows[0]!.usd).toBeCloseTo(SEG_USD, 9);
  expect(statsOf(rows, "openai", "listen", t, rows[0]!.print).calls).toBe(0);
  expect(logs.join("\n")).not.toContain("Kata");
});

test("the price is the one of the provider that is used next", async () => {
  expect(await priceNow(deps())).toEqual({ provider: "OpenAI", usdPerHour: 0.27 });
  speech.models = { listen: { openai: "some-new-model" } };
  expect(await priceNow(deps())).toEqual({ provider: "OpenAI", usdPerHour: null });
  keys = {};
  expect(await priceNow(deps())).toBeNull();
});

describe("reading the text", () => {
  const seg = (n: number, o: Partial<RecSegment>): RecSegment => ({
    n, mime: MIME, at: T0 + (n - 1) * 60_000, ms: 60_000, bytes: 1, parts: 1, closed: true, cut: "pause", state: "done", tries: 0, text: `Kata ${n}.`, usd: null, ...o,
  });
  const paragraphs = (...list: RecSegment[]) => textLines({ segs: list }).map((l) => (l.kind === "text" ? l.text : l.kind));

  test("words repeated by a forced cut are dropped, the longest match and at most six", () => {
    expect(dropRepeated("kita kirim laporan besok,", "Laporan besok pagi ya")).toBe("pagi ya");
    expect(dropRepeated("a b c d e f", "a b c d e f g")).toBe("g");
    expect(dropRepeated("a b c d e f g", "a b c d e f g h")).toBe("a b c d e f g h");
    expect(dropRepeated("kita kirim laporan", "Besok pagi laporan")).toBe("Besok pagi laporan");
    expect(dropRepeated("kirim -", "- besok")).toBe("- besok");
  });

  test("only after a forced cut, and only when the next segment follows directly", () => {
    const next = { at: T0 + 59_000, text: "besok pagi" };
    expect(paragraphs(seg(1, { cut: "hard", text: "kirim besok" }), seg(2, next))).toEqual(["kirim besok", "pagi"]);
    expect(paragraphs(seg(1, { cut: "pause", text: "kirim besok" }), seg(2, next))).toEqual(["kirim besok", "besok pagi"]);
    expect(paragraphs(seg(1, { cut: "hard", text: "kirim besok" }), seg(2, { ...next, at: T0 + 65_000 }))).toEqual(["kirim besok", "besok pagi"]);
    expect(paragraphs(seg(1, { cut: "hard", text: "kirim besok" }), seg(2, { at: T0 + 59_000, text: "Besok." }))).toEqual(["kirim besok"]);
  });

  test("a corrected line reads as the owner wrote it, whole, with the original beside it; the next line stays as it was", () => {
    const list = { segs: [seg(1, { cut: "hard", text: "kirim besok" }), seg(2, { at: T0 + 59_000, text: "besok pigi", fixed: "besok pagi", cut: "hard" }), seg(3, { at: T0 + 118_000, text: "pigi ya" })] };
    expect(textLines(list)).toEqual([
      { kind: "text", n: 1, at: T0, text: "kirim besok" }, { kind: "text", n: 2, at: T0 + 59_000, text: "besok pagi", original: "besok pigi" }, { kind: "text", n: 3, at: T0 + 118_000, text: "ya" },
    ]);
    expect(fullText(list)).toBe("14:00 kirim besok\n\n14:00 besok pagi\n\n14:01 ya");
    // the whole line repeated the one before, so it was not shown; a correction shows it
    expect(paragraphs(seg(1, { cut: "hard", text: "kirim besok" }), seg(2, { at: T0 + 59_000, text: "Besok.", fixed: "Besok!" }))).toEqual(["kirim besok", "Besok!"]);
    expect(paragraphs(seg(1, { state: "new", text: null, fixed: "stale" }))).toEqual(["missing"]);
  });

  test("a time per paragraph, holes, and parts without text", () => {
    const back = T0 + 20 * 60_000;
    expect(fullText({ segs: [seg(1, {}), seg(2, {}), seg(3, { at: back }), seg(4, { at: back + 60_000, state: "silent", text: null }), seg(5, { at: back + 125_000, state: "failed", text: null })] }))
      .toBe("14:00 Kata 1.\n\n14:01 Kata 2.\n\nNot recorded 14:02-14:20\n\n14:20 Kata 3.\n\n14:22 (no text for this part)");
    expect(clockOf(T0)).toBe("14:00");
    expect(fullText({ segs: [seg(1, { state: "silent", text: null }), seg(2, { at: back, state: "silent", text: null })] })).toBe("");
  });
});
