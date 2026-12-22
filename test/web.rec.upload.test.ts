import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appendPart, finishRecording, finishStale, readRecording, recordingsRoot, setPaused,stagePart, startRecording } from "../src/notes/notes.rec.store.ts";
import { REC_IDLE_MS, type RecAction, type RecEnd, type RecPartQuery, type RecPartResult } from "../src/notes/notes.rec.types.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { sendPart } from "../src/web/lib/rec.client.ts";
import { createUploader, RETRY_MS } from "../src/web/lib/rec.upload.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { useTempHome } from "./test.home.ts";

const T0 = Date.UTC(2026, 11, 22, 7, 0);
const MIME = "audio/webm;codecs=opus";
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const blob = (text: string) => new Blob([text]);
type Answer = (q: RecPartQuery, audio: string) => RecPartResult | Promise<RecPartResult>;
const taken: RecPartResult = { ok: true, repeated: false, state: "recording", ended: null, seconds: 0 };

/** An uploader on a hand-moved clock; `answer` is the host. */
function rig(answer: Answer, act: (a: RecAction) => void = () => {}, first = 1) {
  let now = T0;
  let timers: { at: number; fn: () => void }[] = [];
  const sent: string[] = [], acts: RecAction[] = [], over: { ended: RecEnd | null; unsentMs: number }[] = [];
  let finished = 0, open = 0, most = 0;
  const up = createUploader({
    part: async (q, _mime, audio) => {
      open++; most = Math.max(most, open);
      try {
        const text = await audio.text();
        sent.push(`${q.seg}.${q.part}${q.cut ? `:${q.cut}` : ""}=${text}`);
        return await answer(q, text);
      } finally { open--; }
    },
    act: async (a) => { act(a); acts.push(a); sent.push(a); return { state: "recording", ended: null }; },
    now: () => now, onChange: () => {}, onFinished: () => { finished++; },
    later: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
    onOver: (ended, unsentMs) => over.push({ ended, unsentMs }),
  }, first);
  return {
    up, sent, acts, over, finished: () => finished, most: () => most, timers: () => timers.length, now: () => now, jump: (ms: number) => { now += ms; },
    async pass(ms: number) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) { timers = timers.filter((x) => x !== t); t.fn(); }
      await settle();
    },
  };
}

let warn: ReturnType<typeof spyOn>;
beforeEach(() => { warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());
const down = () => { throw new FilesError("POST", "/api", 0, "The dashboard did not answer", "network"); };

describe("order", () => {
  test("parts go one at a time and numbered; the next segment waits for the end of this one", async () => {
    const r = rig(() => taken);
    const a = r.up.open(T0, MIME), b = r.up.open(T0 + 59_000, MIME);
    a.add(blob("a1"), 3000);
    b.add(blob("b1"), 1000);
    await settle();
    expect(r.sent).toEqual(["1.1=a1"]);
    a.add(blob("a2"), 60_000, "hard");
    r.up.act("finish");
    b.add(blob(""), 2000, "end");
    await settle();
    expect(r.sent).toEqual(["1.1=a1", "1.2:hard=a2", "2.1=b1", "2.2:end=", "finish"]);
    expect([r.most(), r.finished(), r.up.waiting()]).toEqual([1, 1, 0]);
  });
  test("an empty part is only sent when it closes the segment", async () => {
    const r = rig(() => taken);
    const a = r.up.open(T0, MIME);
    a.add(blob(""), 1000);
    await settle();
    expect(r.sent).toEqual([]);
  });
});

describe("nothing gets through", () => {
  test("tried again after 1, 2, 4, 8, then every 15 s, without losing or reordering a part", async () => {
    let up = false;
    const r = rig(() => (up ? taken : down()));
    const a = r.up.open(T0, MIME);
    a.add(blob("a1"), 3000);
    await settle();
    expect(r.up.failure()).toBeNull(); // one failure is not told yet
    for (const wait of [...RETRY_MS, RETRY_MS.at(-1)!]) {
      const before = r.sent.length;
      await r.pass(wait - 1);
      a.add(blob("x"), 6000); // new audio does not break the wait
      await settle();
      expect(r.sent).toHaveLength(before);
      await r.pass(1);
      expect(r.sent).toHaveLength(before + 1);
    }
    expect(r.up.failure()).toBeInstanceOf(FilesError);
    expect(r.up.waiting()).toBe(7);
    up = true;
    r.up.retryNow();
    await settle();
    expect(r.sent.slice(-7).map((x) => x.split("=")[0])).toEqual(["1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7"]);
    expect([r.up.waiting(), r.up.failure(), r.timers()]).toEqual([0, null, 0]);
  });
  test("a hidden tab whose timer is late sends with the next audio once the wait is over", async () => {
    let up = false;
    const r = rig(() => (up ? taken : down()));
    const a = r.up.open(T0, MIME);
    a.add(blob("a1"), 3000);
    await settle();
    up = true;
    r.jump(5000); // the timer did not run
    a.add(blob("a2"), 6000);
    await settle();
    expect(r.up.waiting()).toBe(0);
  });
  test("pause and resume keep their place between the parts", async () => {
    let up = false;
    const r = rig(() => (up ? taken : down()));
    r.up.open(T0, MIME).add(blob("a"), 3000, "end");
    r.up.act("pause");
    r.up.act("resume");
    r.up.open(T0 + 60_000, MIME).add(blob("b"), 3000, "end");
    await settle();
    up = true;
    await r.pass(RETRY_MS[0]);
    expect(r.sent.slice(1)).toEqual(["1.1:end=a", "pause", "resume", "2.1:end=b"]);
  });
});

describe("the host's answers", () => {
  test("over: stop and say how much did not get in", async () => {
    const r = rig((q) => (q.part === 2 ? { ok: false, why: "over" } : taken));
    const a = r.up.open(T0, MIME);
    a.add(blob("1"), 3000);
    await settle();
    a.add(blob("2"), 6000);
    a.add(blob("3"), 9000);
    await settle();
    expect(r.over).toEqual([{ ended: null, unsentMs: 6000 }]);
    a.add(blob("4"), 12_000);
    r.up.act("finish");
    await settle();
    expect(r.sent).toEqual(["1.1=1", "1.2=2"]);
  });
  test("a part that ends the recording (3 hours, full disk) stops it too", async () => {
    const r = rig(() => ({ ...taken, state: "writing", ended: "limit" }));
    r.up.open(T0, MIME).add(blob("1"), 3000);
    await settle();
    expect(r.over).toEqual([{ ended: "limit", unsentMs: 0 }]);
  });
  test("a host that keeps refusing is not asked in a tight loop", async () => {
    const r = rig(() => ({ ok: false, why: "gap", expect: { seg: 1, part: 1 } }));
    r.up.open(T0, MIME).add(blob("1"), 3000);
    await settle();
    expect(r.sent.length).toBeLessThan(5);
    expect(r.timers()).toBe(1);
    expect(r.up.waiting()).toBe(1);
  });
  test("409 without why, or any other error, is thrown by the client, so the part is sent again", async () => {
    const real = globalThis.fetch;
    const answers: Response[] = [
      Response.json({ token: "t" }), Response.json({ error: "Agents can't do this." }, { status: 409 }),
      Response.json({ error: "The disk is full.", code: "rec-disk" }, { status: 409 }),
      Response.json({ ok: false, why: "gap", expect: { seg: 1, part: 2 } }, { status: 409 }),
    ];
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return answers.shift()!; }) as typeof fetch;
    try {
      resetSession();
      const q = { seg: 1, part: 3, at: T0, ms: 9000 };
      await expect(sendPart("note0001", q, MIME, blob("x"))).rejects.toThrow("Agents can't do this.");
      await expect(sendPart("note0001", q, MIME, blob("x"))).rejects.toMatchObject({ code: "rec-disk" });
      expect(await sendPart("note0001", { ...q, cut: "end" }, MIME, blob("x"))).toEqual({ ok: false, why: "gap", expect: { seg: 1, part: 2 } });
      expect(calls.at(-1)!.url).toBe(`/api/recordings/note0001/parts?seg=1&part=3&at=${T0}&ms=9000&cut=end`);
      expect(calls.at(-1)!.init!.headers).toMatchObject({ "X-CM-Token": "t", "Content-Type": MIME });
    } finally { globalThis.fetch = real; resetSession(); }
  });
});

describe("against the real store", () => {
  const NOTE = "note000001";
  useTempHome();
  const host = (clock: () => number): Answer => (q, audio) =>
    appendPart({ ...q, note: NOTE, mime: MIME, staged: stagePart(new TextEncoder().encode(audio)) }, () => "writing", clock(), () => null);
  const audioOf = (n: number) => readFileSync(join(recordingsRoot(), NOTE, `000${n}.webm`), "utf8");

  test("an answer that got lost: the part is sent again and stored once", async () => {
    startRecording({ note: NOTE, project: "_global" }, T0);
    let lose = true;
    const r = rig(async (q, a) => { const out = await host(r.now)(q, a); if (q.part === 2 && lose) { lose = false; down(); } return out; });
    const a = r.up.open(T0, MIME);
    a.add(blob("one "), 3000);
    a.add(blob("two "), 6000);
    a.add(blob("three"), 9000, "end");
    await settle();
    await r.pass(RETRY_MS[0]);
    expect(audioOf(1)).toBe("one two three");
    expect(readRecording(NOTE).segs).toMatchObject([{ parts: 3, ms: 9000, closed: true, cut: "end" }]);
  });
  test("taken: another recorder has this number, so the segment and those after it move behind it", async () => {
    startRecording({ note: NOTE, project: "_global" }, T0);
    const other = rig((q, a) => host(() => T0)(q, a));
    other.up.open(T0 - 5000, MIME).add(blob("theirs"), 3000, "end");
    await settle();
    const r = rig((q, a) => host(() => T0)(q, a));
    r.up.open(T0, MIME).add(blob("mine"), 3000, "pause");
    r.up.open(T0 + 3000, MIME).add(blob("mine too"), 3000, "end");
    await settle();
    expect([1, 2, 3].map(audioOf)).toEqual(["theirs", "mine", "mine too"]);
    expect(r.up.waiting()).toBe(0);
  });
  test("gap: a recorder that starts with too high a number is put right", async () => {
    startRecording({ note: NOTE, project: "_global" }, T0);
    const r = rig((q, a) => host(() => T0)(q, a), undefined, 4);
    const a = r.up.open(T0, MIME);
    a.add(blob("x"), 3000);
    a.add(blob("y"), 6000, "end");
    r.up.open(T0 + 6000, MIME).add(blob("z"), 3000, "end");
    await settle();
    expect(readRecording(NOTE).segs.map((s) => [s.n, s.parts])).toEqual([[1, 2], [2, 1]]);
  });
  test("offline for so long that the host finished: the recording goes on and nothing is missing", async () => {
    startRecording({ note: NOTE, project: "_global" }, T0);
    let up = true;
    const r = rig((q, a) => (up ? host(r.now)(q, a) : down()), (a) => { if (a === "finish") finishRecording(NOTE, () => "writing", r.now()); else setPaused(NOTE, a === "pause", r.now()); });
    const a = r.up.open(T0, MIME);
    a.add(blob("1"), 3000);
    await settle();
    up = false;
    a.add(blob("2"), 6000);
    await settle();
    expect(finishStale(() => "writing", T0 + REC_IDLE_MS, T0, () => {})?.ended).toBe("idle");
    up = true;
    a.add(blob("3"), 9000, "end");
    r.up.act("finish");
    await r.pass(REC_IDLE_MS);
    expect(audioOf(1)).toBe("123");
    expect(readRecording(NOTE)).toMatchObject({ state: "writing", ended: "owner" });
    expect(r.finished()).toBe(1);
  });
});
