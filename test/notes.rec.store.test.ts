import { describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  activeRecording, appendPart, deleteAudio, finishRecording, finishStale, fixSegment, listBriefs, readRecording, recordingsRoot, recStagingDir, saveSegmentText, segmentAudio,
  setPaused, stagePart, startRecording, sweepStagedParts, updateRecording,
} from "../src/notes/notes.rec.store.ts";
import { REC_FIX_MAX, REC_IDLE_MS, REC_KEEP_FREE_BYTES, REC_MAX_MS, REC_PART_MAX_BYTES, REC_PAUSE_MAX_MS, REC_STAGED_KEEP_MS, REC_START_FREE_BYTES, type RecPartQuery } from "../src/notes/notes.rec.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const NOTE = "0a1b2c3d4e5f";
const OTHER = "ffffffffffff";
const T0 = Date.parse("2026-12-22T14:00:00.000Z");
const MIME = "audio/webm;codecs=opus";
const WRITING = () => "writing" as const;
const plenty =() => REC_START_FREE_BYTES * 10;
const never = (note: string, err: Error) => { throw new Error(`${note}: ${err.message}`); };

const dir = (note = NOTE) => join(recordingsRoot(), note);
const file = (name = "0001.webm") => join(dir(), name);
const audio = (name?: string) => readFileSync(file(name), "utf8");
const start = (note = NOTE, now = T0) => startRecording({ note, project: "_global" }, now, plenty);
/** Sends `text` as one part; segment n starts at second n unless told otherwise. */
const send = (seg: number, part: number, text: string, o: Partial<RecPartQuery> & { note?: string; mime?: string; now?: number; free?: () => number | null } = {}) => {
  const { note = NOTE, mime = MIME, now = T0, free = plenty, ...q } = o;
  return appendPart({ note, seg, part, at: T0 + seg * 1000, ms: part * 3000, mime, staged: stagePart(Buffer.from(text)), ...q }, WRITING, now, free);
};
const reasonOf = (fn: () => unknown): string => {
  try { fn(); } catch (err) { return `${(err as { reason?: string }).reason}:${(err as { code?: string }).code ?? ""}`; }
  return "no error";
};

describe("parts", () => {
  test("are joined in order, a segment per file", () => {
    start();
    expect(send(1, 1, "aa")).toEqual({ ok: true, repeated: false, state: "recording", ended: null, seconds: 3 });
    send(1, 2, "bb", { cut: "pause" });
    send(2, 1, "cc", { mime: "audio/mp4" });
    expect(audio()).toBe("aabb");
    expect(audio("0002.mp4")).toBe("cc");
    const [one, two] = readRecording(NOTE).segs;
    expect(one).toMatchObject({ n: 1, mime: MIME, ms: 6000, bytes: 4, parts: 2, closed: true, cut: "pause", state: "new", text: null });
    expect(two).toMatchObject({ n: 2, bytes: 2, parts: 1, closed: false, cut: null });
  });

  test("a repeated part changes nothing, also after the end", () => {
    start();
    send(1, 1, "aa");
    send(1, 2, "bb");
    const before = readFileSync(file("rec.json"), "utf8");
    expect(send(1, 1, "aa")).toMatchObject({ ok: true, repeated: true });
    expect(send(1, 2, "bb")).toMatchObject({ ok: true, repeated: true });
    expect(audio()).toBe("aabb");
    expect(readFileSync(file("rec.json"), "utf8")).toBe(before);
    finishRecording(NOTE, WRITING, T0);
    expect(send(1, 2, "bb")).toMatchObject({ ok: true, repeated: true, state: "writing", ended: "owner" });
  });

  test("a gap is refused with the expected number and writes nothing", () => {
    start();
    expect(send(1, 2, "bb")).toEqual({ ok: false, why: "gap", expect: { seg: 1, part: 1 } });
    send(1, 1, "aa");
    expect(send(1, 3, "cc")).toEqual({ ok: false, why: "gap", expect: { seg: 1, part: 2 } });
    expect(send(3, 1, "dd")).toEqual({ ok: false, why: "gap", expect: { seg: 2, part: 1 } });
    expect(audio()).toBe("aa");
    expect(readdirSync(dir()).sort()).toEqual(["0001.webm", "rec.json"]);
  });

  test("a second recorder that took the same segment number is told, not ignored", () => {
    start();
    send(1, 1, "aa");
    expect(send(1, 1, "zz", { at: T0 + 5 })).toEqual({ ok: false, why: "taken", expect: { seg: 2, part: 1 } });
    expect(audio()).toBe("aa");
  });

  test("calls at the same time end up whole and in order", async () => {
    start();
    const results = await Promise.all(["a", "a", "b", "b", "c"].map(async (t) => send(1, t.charCodeAt(0) - 96, t.repeat(1000))));
    expect(results.map((r) => r.ok && r.repeated)).toEqual([false, true, false, true, false]);
    expect(audio()).toBe("a".repeat(1000) + "b".repeat(1000) + "c".repeat(1000));
  });

  test("only the last part of a segment may be empty", () => {
    start();
    send(1, 1, "aa");
    expect(reasonOf(() => send(1, 2, ""))).toBe("invalid:");
    expect(send(1, 2, "", { cut: "end" })).toMatchObject({ ok: true });
    expect(readRecording(NOTE).segs[0]).toMatchObject({ bytes: 2, parts: 2, closed: true, cut: "end" });
  });

  test("the staged copy goes away whatever the answer is", () => {
    start();
    send(1, 1, "aa");
    send(1, 1, "aa");
    send(1, 5, "ee");
    expect(reasonOf(() => send(1, 2, "bb", { ms: -1 }))).toBe("invalid:");
    expect(readdirSync(recStagingDir())).toEqual([]);
  });
});

describe("a crash", () => {
  test("between the audio write and rec.json never doubles or corrupts audio", () => {
    start();
    send(1, 1, "aa");
    const before = readFileSync(file("rec.json"));
    send(1, 2, "bb");
    writeFileSync(file("rec.json"), before); // the host died before rec.json: the browser got no answer and sends part 2 again
    expect(audio()).toBe("aabb");
    expect(segmentAudio(NOTE, 1)?.bytes).toBe(2);
    expect(send(1, 2, "bb")).toMatchObject({ ok: true, repeated: false });
    expect(audio()).toBe("aabb");
  });

  test("in the middle of an append leaves half a part, which is cut off first", () => {
    start();
    send(1, 1, "aa");
    appendFileSync(file(), "half of a longer part");
    send(1, 2, "bb");
    expect(audio()).toBe("aabb");
  });

  test("during the first part of a segment leaves a file rec.json does not know", () => {
    start();
    writeFileSync(file(), "left over");
    send(1, 1, "aa");
    expect(audio()).toBe("aa");
  });

  test("while rec.json is written leaves the old one valid, and the leftover is no trouble", () => {
    start();
    writeFileSync(join(dir(), ".rec.json.tmp"), '{"v":1,"no');
    expect(readRecording(NOTE).segs).toEqual([]);
    send(1, 1, "aa");
    expect(readRecording(NOTE).segs).toHaveLength(1);
    expect(readdirSync(dir()).sort()).toEqual(["0001.webm", "rec.json"]);
  });

  test("before the first rec.json leaves a folder that blocks nothing", () => {
    mkdirSync(dir(), { recursive: true });
    expect(activeRecording(never)).toBeNull();
    expect(start().state).toBe("recording");
  });

  posixOnly("a folder without write permission").test("a failed rec.json write is an error, and sending the part again stores it once", () => {
    start();
    send(1, 1, "aa");
    chmodSync(dir(), 0o500); // the audio file can still be written, a new rec.json can't
    try {
      expect(() => send(1, 2, "bb")).toThrow("rec.json");
      expect(audio()).toBe("aabb");
    } finally {
      chmodSync(dir(), 0o700);
    }
    expect(readRecording(NOTE).segs[0]).toMatchObject({ bytes: 2, parts: 1 });
    expect(send(1, 2, "bb")).toMatchObject({ ok: true, repeated: false });
    expect(audio()).toBe("aabb");
  });
});

describe("paths", () => {
  test("a bad id is refused everywhere", () => {
    for (const note of ["", "..", "../../etc", "0a1b2c3d/../x", "0A1B2C3D4E5F", "a", `${NOTE}\0`]) {
      for (const fn of [() => start(note), () => readRecording(note), () => send(1, 1, "a", { note }), () => segmentAudio(note, 1), () => deleteAudio(note)]) expect(reasonOf(fn)).toBe("invalid:");
    }
    expect(readdirSync(recordingsRoot())).toEqual([".staging"]);
    expect(reasonOf(() => readRecording(OTHER))).toBe("not_found:");
  });

  test("bad numbers, types and staged ids are refused", () => {
    start();
    for (const bad of [{ seg: 0 }, { seg: 10_000 }, { seg: 1.5 }, { part: 0 }, { at: -1 }, { ms: Number.NaN }, { cut: "x" as "end" }, { mime: "audio/webm/../../x" }, { mime: "text/html" }]) {
      expect(reasonOf(() => send(1, 1, "a", bad))).toBe("invalid:");
    }
    const part = { note: NOTE, seg: 1, part: 1, at: T0, ms: 1, mime: MIME };
    expect(reasonOf(() => appendPart({ ...part, staged: "../../config.json" }, WRITING, T0, plenty))).toBe("invalid:");
    expect(reasonOf(() => appendPart({ ...part, staged: crypto.randomUUID() }, WRITING, T0, plenty))).toBe("not_found:");
    expect(readRecording(NOTE).segs).toEqual([]);
  });

  posixOnly("symlinks").test("a link on the way is refused: the root, the note's folder, the audio file, rec.json, the staged part", () => {
    const out = join(ctx.home, "outside");
    mkdirSync(out);
    mkdirSync(ctx.app, { recursive: true });
    symlinkSync(out, recordingsRoot());
    expect(reasonOf(() => start())).toBe("invalid:");
    rmSync(recordingsRoot());
    mkdirSync(recordingsRoot());
    symlinkSync(out, dir());
    expect(reasonOf(() => start())).toBe("invalid:");
    rmSync(dir());
    expect(readdirSync(out)).toEqual([]);

    start();
    writeFileSync(join(out, "victim"), "keep me");
    symlinkSync(join(out, "victim"), file());
    expect(() => send(1, 1, "aa")).toThrow();
    expect(readFileSync(join(out, "victim"), "utf8")).toBe("keep me");
    rmSync(file());

    const id = crypto.randomUUID();
    symlinkSync(join(out, "victim"), join(recStagingDir(), id));
    expect(reasonOf(() => appendPart({ note: NOTE, seg: 1, part: 1, at: T0, ms: 1, mime: MIME, staged: id }, WRITING, T0, plenty))).toBe("invalid:");
    expect(existsSync(join(out, "victim"))).toBe(true);

    renameSync(file("rec.json"), join(out, "rec.json"));
    symlinkSync(join(out, "rec.json"), file("rec.json"));
    expect(reasonOf(() => readRecording(NOTE))).toBe("invalid:");
  });

  test("folders are 0700 and files 0600", () => {
    start();
    const id = stagePart(Buffer.from("aa"));
    expect(recStagingDir()).toBe(join(ctx.app, "recordings", ".staging")); // inside the folder agents can't open
    expectMode(recStagingDir(), 0o700);
    expectMode(join(recStagingDir(), id), 0o600);
    expect(sweepStagedParts(Date.now())).toBe(0);
    expect(sweepStagedParts(Date.now() + REC_STAGED_KEEP_MS + 5000)).toBe(1);
    send(1, 1, "aa");
    for (const d of [recordingsRoot(), dir()]) expectMode(d, 0o700);
    for (const f of ["rec.json", "0001.webm"]) expectMode(file(f), 0o600);
  });
});

describe("limits", () => {
  test("a part over 2 MB is refused by the server's and by the host's check", () => {
    start();
    expect(reasonOf(() => stagePart(new Uint8Array(REC_PART_MAX_BYTES + 1)))).toBe("invalid:");
    const id = stagePart(Buffer.from("x"));
    writeFileSync(join(recStagingDir(), id), new Uint8Array(REC_PART_MAX_BYTES + 1));
    expect(reasonOf(() => appendPart({ note: NOTE, seg: 1, part: 1, at: T0, ms: 1, mime: MIME, staged: id }, WRITING, T0, plenty))).toBe("invalid:");
  });

  test("no start below 1 GB free; an unknown figure does not stop it", () => {
    expect(reasonOf(() => startRecording({ note: NOTE, project: "_global" }, T0, () => REC_START_FREE_BYTES - 1))).toBe("conflict:rec-disk");
    expect(existsSync(dir())).toBe(false);
    expect(startRecording({ note: NOTE, project: "_global" }, T0, () => null).state).toBe("recording");
  });

  test("the part that leaves less than 500 MB is kept and ends the recording", () => {
    start();
    expect(send(1, 1, "aa", { free: () => REC_KEEP_FREE_BYTES - 1 })).toMatchObject({ ok: true, state: "writing", ended: "disk" });
    expect(audio()).toBe("aa");
    expect(send(1, 2, "bb")).toEqual({ ok: false, why: "over" });
  });

  test("the part that reaches three hours is kept and ends the recording", () => {
    start();
    expect(send(1, 1, "aa", { ms: REC_MAX_MS - 1000, cut: "hard" })).toMatchObject({ state: "recording" });
    expect(send(2, 1, "bb", { ms: 1000 })).toMatchObject({ ok: true, state: "writing", ended: "limit", seconds: REC_MAX_MS / 1000 });
    expect(audio("0002.webm")).toBe("bb");
  });
});

describe("one active recording, and its end", () => {
  test("a second start is a 409 until the first one ends, also while it is paused", () => {
    start();
    expect(reasonOf(() => start(OTHER))).toBe("conflict:rec-active");
    setPaused(NOTE, true, T0);
    expect(reasonOf(() => start(OTHER))).toBe("conflict:rec-active");
    finishRecording(NOTE, WRITING, T0);
    expect(start(OTHER).note).toBe(OTHER);
    expect(activeRecording(never)?.note).toBe(OTHER);
    expect(reasonOf(() => start(NOTE))).toBe("conflict:rec-active");
    finishRecording(OTHER, WRITING, T0);
    expect(reasonOf(() => start(NOTE))).toBe("conflict:"); // it has one already
  });

  test("Stop closes open segments; a private project is held; without audio there is nothing to write", () => {
    start();
    send(1, 1, "aa");
    send(2, 1, "", { cut: "end" });
    const rec = finishRecording(NOTE, () => "held", T0 + 9000);
    expect(rec).toMatchObject({ state: "held", why: "private", ended: "owner", endedAt: new Date(T0 + 9000).toISOString() });
    expect(rec.segs).toMatchObject([{ closed: true, cut: "end", state: "new" }, { closed: true, state: "silent" }]);
    expect(finishRecording(NOTE, WRITING, T0 + 10_000)).toEqual(rec); // a second Stop changes nothing
    start(OTHER);
    expect(finishRecording(OTHER, WRITING, T0)).toMatchObject({ state: "ready", why: null });
  });

  test("pause, late parts, resume; not after the owner's Stop", () => {
    start();
    send(1, 1, "aa");
    expect(setPaused(NOTE, true, T0).state).toBe("paused");
    expect(send(1, 2, "bb", { cut: "end" })).toMatchObject({ ok: true, state: "paused" });
    expect(setPaused(NOTE, false, T0).state).toBe("recording");
    finishRecording(NOTE, WRITING, T0);
    for (const paused of [true, false]) expect(reasonOf(() => setPaused(NOTE, paused, T0))).toBe("conflict:rec-over");
  });

  test("a silent browser ends it after 10 min, a pause after 2 h, counted from the last sign of life", () => {
    start();
    send(1, 1, "aa", { now: T0 + 60_000 });
    expect(finishStale(WRITING,T0 + 60_000 + REC_IDLE_MS - 1, 0, never)).toBeNull();
    setPaused(NOTE, true, T0 + 60_000);
    expect(finishStale(WRITING,T0 + 60_000 + REC_IDLE_MS, 0, never)).toBeNull();
    expect(finishStale(() => "held", T0 + 60_000 + REC_PAUSE_MAX_MS, 0, never)).toMatchObject({ state: "held", ended: "idle", endedAt: new Date(T0 + 60_000).toISOString() });
    expect(finishStale(WRITING,T0 + 9 * REC_PAUSE_MAX_MS, 0, never)).toBeNull();
  });

  test("the time no host was running does not count as silence", () => {
    start();
    send(1, 1, "aa");
    const up = T0 + 3 * REC_PAUSE_MAX_MS; // the computer was off for hours
    expect(finishStale(WRITING, up + REC_IDLE_MS - 1, up, never)).toBeNull();
    expect(finishStale(WRITING, up + REC_IDLE_MS, up, never)).toMatchObject({ ended: "idle", endedAt: new Date(T0).toISOString() });
  });

  test("parts a browser kept while offline for longer are still taken, and the text of that segment is written again", () => {
    start();
    send(1, 1, "aa");
    finishStale(WRITING,T0 + REC_IDLE_MS, 0, never);
    saveSegmentText(NOTE, 1, 2, { state: "done", tries: 1, text: "half", usd: 0.1 });
    updateRecording(NOTE, ["writing"], (r) => { r.state = "ready"; r.summary = { state: "done", hash: "h", usd: 0.2 }; });
    expect(send(1, 2, "bb", { now: T0 + REC_IDLE_MS + 5 })).toMatchObject({ ok: true, repeated: false, state: "recording", ended: null });
    expect(audio()).toBe("aabb");
    const rec = readRecording(NOTE);
    expect(rec).toMatchObject({ endedAt: null, summary: { state: "none", hash: "h" } });
    expect(rec.segs[0]).toMatchObject({ closed: false, cut: null, state: "new", text: null });
  });

  test("but not while another recording runs", () => {
    start();
    send(1, 1, "aa");
    finishStale(WRITING,T0 + REC_IDLE_MS, 0, never);
    start(OTHER);
    expect(send(1, 2, "bb")).toEqual({ ok: false, why: "over" });
    expect(reasonOf(() => setPaused(NOTE, false, T0))).toBe("conflict:rec-over");
  });
});

describe("text, list and deleting", () => {
  const ended = () => {
    start();
    send(1, 1, "aaaa", { cut: "pause" });
    send(2, 1, "bb");
    finishRecording(NOTE, WRITING, T0);
  };

  test("text made from a shorter segment is not stored; a step in the wrong state does nothing", () => {
    ended();
    expect(saveSegmentText(NOTE, 1, 3, { state: "done", tries: 1, text: "old", usd: null })).toBeNull();
    expect(saveSegmentText(NOTE, 1, 4, { state: "done", tries: 1, text: "hello", usd: 0.01 })?.segs[0]).toMatchObject({ state: "done", text: "hello", usd: 0.01, bytes: 4 });
    expect(updateRecording(NOTE, ["summarising"], (r) => { r.state = "ready"; })).toBeNull();
    expect(readRecording(NOTE).state).toBe("writing");
  });

  test("delete audio removes every audio file, keeps text and summary, and says no while recording", () => {
    start();
    send(1, 1, "aaaa");
    expect(reasonOf(() => deleteAudio(NOTE))).toBe("conflict:rec-active");
    finishRecording(NOTE, WRITING, T0);
    saveSegmentText(NOTE, 1, 4, { state: "done", tries: 1, text: "hello", usd: 0.01 });
    updateRecording(NOTE, ["writing"], (r) => { r.state = "ready"; r.summary = { state: "done", hash: "h", usd: 0.2 }; });
    writeFileSync(file("0002.mp4"), "xx"); // left by a crash, unknown to rec.json
    expect(deleteAudio(NOTE)).toBe(6);
    expect(readdirSync(dir())).toEqual(["rec.json"]);
    expect(readRecording(NOTE)).toMatchObject({ audio: "deleted", state: "ready", segs: [{ state: "done", text: "hello" }], summary: { state: "done", hash: "h" } });
    expect(segmentAudio(NOTE, 1)).toBeNull();
    expect(deleteAudio(NOTE)).toBe(0);
  });

  test("deleting before the text is written does not leave it waiting for ever", () => {
    ended();
    saveSegmentText(NOTE, 1, 4, { state: "done", tries: 1, text: "hello", usd: null });
    deleteAudio(NOTE);
    expect(readRecording(NOTE)).toMatchObject({ state: "ready", segs: [{ state: "done", text: "hello" }, { state: "failed", text: null }] });
  });

  test("a correction lies beside the text, which never changes; null takes it away and leaves the file as before", () => {
    ended();
    saveSegmentText(NOTE, 1, 4, { state: "done", tries: 1, text: "on Fryday", usd: 0.01 });
    const before = readFileSync(file("rec.json"), "utf8");
    expect(before).not.toContain("fixed"); // as 3.31.1 writes it
    expect(fixSegment(NOTE, 1, "  on\n Friday ")).toMatchObject({ text: "on Fryday", fixed: "on Friday" });
    expect(readRecording(NOTE).segs[0]).toMatchObject({ state: "done", text: "on Fryday", fixed: "on Friday", usd: 0.01, bytes: 4 });
    expect(fixSegment(NOTE, 1, null)).not.toHaveProperty("fixed");
    expect(readFileSync(file("rec.json"), "utf8")).toBe(before);
  });

  test("a correction needs words, a limit, and a segment with text", () => {
    ended();
    saveSegmentText(NOTE, 1, 4, { state: "done", tries: 1, text: "hello", usd: null });
    for (const text of ["", "  \n", "a".repeat(REC_FIX_MAX + 1), 5, undefined]) expect(reasonOf(() => fixSegment(NOTE, 1, text))).toBe("invalid:");
    for (const n of [0, 1.5, "1", undefined]) expect(reasonOf(() => fixSegment(NOTE, n, "x"))).toBe("invalid:");
    expect(reasonOf(() => fixSegment(NOTE, 2, "x"))).toBe("conflict:"); // no text yet
    expect(reasonOf(() => fixSegment(NOTE, 3, "x"))).toBe("not_found:");
    expect(reasonOf(() => fixSegment(OTHER, 1, "x"))).toBe("not_found:");
    expect(readFileSync(file("rec.json"), "utf8")).not.toContain("fixed");
    expect(fixSegment(NOTE, 1, "a".repeat(REC_FIX_MAX)).fixed).toHaveLength(REC_FIX_MAX);
  });

  test("a new part of a corrected segment clears its correction, not that of another", () => {
    start();
    send(1, 1, "aa", { cut: "pause" });
    send(2, 1, "bb");
    finishStale(WRITING, T0 + REC_IDLE_MS, 0, never);
    for (const n of [1, 2]) {
      saveSegmentText(NOTE, n, 2, { state: "done", tries: 1, text: `t${n}`, usd: null });
      fixSegment(NOTE, n, `fixed ${n}`);
    }
    expect(send(2, 2, "cc")).toMatchObject({ ok: true, repeated: false });
    const [one, two] = readRecording(NOTE).segs;
    expect(one).toMatchObject({ text: "t1", fixed: "fixed 1" });
    expect(two).toMatchObject({ state: "new", text: null });
    expect(two).not.toHaveProperty("fixed");
  });

  test("segmentAudio gives the file and the bytes that count", () => {
    ended();
    expect(segmentAudio(NOTE, 1)).toEqual({ path: file(), mime: MIME, bytes: 4 });
    expect(segmentAudio(NOTE, 9)).toBeNull();
  });

  test("the list follows changes, and one broken rec.json is reported without hiding the others", () => {
    ended();
    expect(listBriefs(never)).toEqual(new Map([[NOTE, { seconds: 6, state: "writing" }]]));
    updateRecording(NOTE, ["writing"], (r) => { r.state = "ready"; });
    expect(listBriefs(never).get(NOTE)?.state).toBe("ready");
    mkdirSync(dir(OTHER));
    writeFileSync(join(dir(OTHER), "rec.json"), "{broken");
    const bad: string[] = [];
    expect([...listBriefs((note) => bad.push(note)).keys()]).toEqual([NOTE]);
    expect(bad).toEqual([OTHER]);
    expect(start("abcabcabc").state).toBe("recording");
  });
});
