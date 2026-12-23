import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { type Config, loadConfigSync } from "../src/config/config.store.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import { blockHash, isPrivateProject, placeBlock, startRecordings, summaryBlock, type RecSteps, type SummaryResult, type TextResult } from "../src/notes/notes.rec.host.ts";
import { appendPart, finishRecording, readRecording, saveSegmentText, segmentAudio, stagePart, startRecording, updateRecording } from "../src/notes/notes.rec.store.ts";
import { REC_IDLE_MS, REC_RETRY_EVERY_MS, REC_TRASH_KEEP_MS, type RecActive, type Recording, type RecordingVerbs, type RecSummary } from "../src/notes/notes.rec.types.ts";
import { writeSummary } from "../src/notes/notes.rec.summary.ts";
import { fullText, priceNow, type RecTextDeps, writeText } from "../src/notes/notes.rec.text.ts";
import type { Note, NotesVerbs } from "../src/notes/notes.types.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const HOUR = 3_600_000;
const SUMMARY: RecSummary = {
  title: "Budget talk", discussed: ["The budget"], decisions: ["Ship on Friday"], tasks: [{ text: "Send the offer", who: "Ana" }, { text: "Call back", who: null }],
  sources: [{ text: "The budget", segs: [1] }, { text: "Send the offer (Ana)", segs: [1] }],
};
let clock = 0;
let open: { dispose(): void }[] = [];
afterEach(() => { for (const h of open) h.dispose(); open = []; });

type Verbs = NotesVerbs & RecordingVerbs;
/** A host over the temp home; starting another one is a restart. The fakes write "words n" for each open segment. */
function host(steps: RecSteps = {}) {
  clock ||= Date.now();
  const calls = { text: 0, summary: 0 };
  const logs: string[] = [];
  const h = startNotes({
    log: (l) => logs.push(l), tasks: null, now: () => clock, index: openNotesIndex({ path: join(ctx.app, "t.db"), fts: false }), everyMs: HOUR,
    recordings: { writeText: async (rec) => (calls.text++, fill(rec)), writeSummary: async () => (calls.summary++, { summary: SUMMARY, usd: 0.02 }), free: () => null, isPrivate: () => false, ...steps },
  });
  open.push(h);
  const call = <V extends keyof Verbs>(verb: V, args: Verbs[V]["args"]) => (h.handlers as unknown as Record<string, (a: unknown, c: unknown) => unknown>)[verb]!(args, {}) as Verbs[V]["result"];
  return { h, call, calls, logs, stop: () => h.dispose() };
}
type Host = ReturnType<typeof host>;
function fill(rec: Recording): TextResult {
  for (const s of rec.segs) if (s.state === "new") saveSegmentText(rec.note, s.n, s.bytes, { state: "done", tries: 1, text: `words ${s.n}`, usd: 0.01 });
  return { state: "done" };
}
/** The recording part alone, with one fake note, for the tests that turn its clock. */
const NOTE = "0a1b2c3d4e5f";
function ticking(steps: RecSteps) {
  clock ||= Date.now();
  const note = { id: NOTE, title: "Call", body: "" } as Note;
  const notes = { create: () => note, find: () => note, save: (_id: string, patch: Partial<Note>) => void Object.assign(note, patch), trash: () => {} };
  const h = startRecordings({ notes, log: () => {}, now: () => clock, everyMs: HOUR, free: () => null, isPrivate: () => false, writeSummary: async () => ({ summary: SUMMARY, usd: 0 }), ...steps });
  open.push(h);
  return h;
}
function record(): void {
  startRecording({ note: NOTE, project: "_global" }, clock, () => null);
  appendPart({ note: NOTE, seg: 1, part: 1, at: 1000, ms: 3000, mime: "audio/webm", staged: stagePart(Buffer.from("aa")) }, () => "writing", clock, () => null);
}
const part = (h: Host, note: string, seg: number, n: number, text = "aa") => h.call("notes.rec.part", { note, seg, part: n, at: 1000 * seg, ms: 3000 * n, mime: "audio/webm", staged: stagePart(Buffer.from(text)) });
const begin = async (h: Host, a: { project?: string; title?: string } = {}) => {
  const r = (await h.call("notes.rec.start", a)) as RecActive;
  await part(h, r.note, 1, 1);
  return r.note;
};
const finish = (h: Host, note: string) => h.call("notes.rec.state", { note, action: "finish" });
/** Waits for the work that a verb started. */
async function until(note: string, state: string): Promise<Recording> {
  for (let i = 0; i < 200; i++) {
    const rec = readRecording(note);
    if (rec.state === state) return rec;
    await Bun.sleep(5);
  }
  throw new Error(`${note} is ${readRecording(note).state}, not ${state}`);
}
const bodyOf = async (h: Host, id: string) => (await h.call("notes.get", { id })).note.body;
const reasonOf = async (fn: () => unknown): Promise<string> => {
  try { await fn(); } catch (err) { return `${(err as { reason?: string }).reason}:${(err as { code?: string }).code ?? ""}`; }
  return "no error";
};

describe("from Stop to the note", () => {
  test("text, then the summary with decisions and action items above what the owner typed, and a better title", async () => {
    const h = host();
    const note = await begin(h);
    const before = (await h.call("notes.get", { id: note })).note;
    expect(before.title).toMatch(/^Recording \d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect(before.recording).toEqual({ seconds: 3, state: "recording" });
    await h.call("notes.update", { id: note, body: "my own words" });
    expect(await finish(h, note)).toEqual({ state: "writing", ended: "owner" });
    const rec = await until(note, "ready");
    expect(rec.summary).toMatchObject({ state: "done", usd: 0.02, sources: SUMMARY.sources });
    const after = (await h.call("notes.get", { id: note })).note;
    for (const s of rec.summary.sources!) expect(after.body).toMatch(new RegExp(`^- (\\[ \\] )?${s.text.replace(/[()]/g, "\\$&")}$`, "m")); // a source names its bullet word for word
    expect(after.title).toBe("Budget talk");
    expect(after.body).toBe("## Summary\n\n- The budget\n\n## Decisions\n\n- Ship on Friday\n\n## Action items\n\n- [ ] Send the offer (Ana)\n- [ ] Call back\n\nmy own words");
    expect(await h.call("notes.rec.get", { note })).toMatchObject({ seconds: 3, bytes: 2, usd: 0.03 });
    expect((await h.call("notes.list", {})).items[0]!.recording).toEqual({ seconds: 3, state: "ready" });
  });

  test("a title the owner gave stays", async () => {
    const h = host();
    const note = await begin(h, { title: "Client call" });
    await finish(h, note);
    await until(note, "ready");
    expect((await h.call("notes.get", { id: note })).note.title).toBe("Client call");
  });

  test("a rerun replaces the block when it is unchanged, else the new one goes on top", async () => {
    let title = "One";
    const h = host({ writeSummary: async () => ({ summary: { title: "t", discussed: [title], decisions: [], tasks: [], sources: [] }, usd: null }) });
    const note = await begin(h);
    await finish(h, note);
    await until(note, "ready");
    await h.call("notes.update", { id: note, body: `typed above\n\n${await bodyOf(h, note)}\ntyped below` });
    title = "Two";
    expect((await h.call("notes.rec.retry", { note, what: "summary" })).state).toBe("summarising");
    await until(note, "ready");
    expect(await bodyOf(h, note)).toBe("typed above\n\n## Summary\n\n- Two\n\ntyped below");
    await h.call("notes.update", { id: note, body: (await bodyOf(h, note)).replace("- Two", "- Two, as I see it") });
    title = "Three";
    await h.call("notes.rec.retry", { note, what: "summary" });
    await until(note, "ready");
    expect(await bodyOf(h, note)).toBe("## Summary\n\n- Three\n\ntyped above\n\n## Summary\n\n- Two, as I see it\n\ntyped below");
  });

  test("no words: ready without a summary; a failed or too long one says so and can be asked again", async () => {
    const h = host({ writeText: async (rec) => (saveSegmentText(rec.note, 1, 2, { state: "silent", tries: 1, text: null, usd: 0 }), { state: "done" }) });
    const quiet = await begin(h);
    await finish(h, quiet);
    expect((await until(quiet, "ready")).summary.state).toBe("none");
    expect(h.calls.summary).toBe(0);
    expect(await reasonOf(() => h.call("notes.rec.retry", { note: quiet, what: "summary" }))).toBe("conflict:");
    h.stop();

    const answers: SummaryResult[] = [{ failed: true }, { tooLong: true }, { summary: SUMMARY, usd: 0 }];
    const g = host({ writeSummary: async () => answers.shift()! });
    const note = await begin(g);
    await finish(g, note);
    expect(await until(note, "ready")).toMatchObject({ why: null, summary: { state: "failed" } });
    expect(await bodyOf(g, note)).toBe("");
    for (const want of [{ why: "too-long", summary: { state: "failed" } }, { why: null, summary: { state: "done" } }]) {
      await g.call("notes.rec.retry", { note, what: "summary" });
      expect(await until(note, "ready")).toMatchObject(want);
    }
  });

  test("sources follow the summary that stands in the note: a failed one keeps them, a new one replaces them", async () => {
    const answers: SummaryResult[] = [{ summary: SUMMARY, usd: 0 }, { failed: true }, { summary: { ...SUMMARY, sources: [] }, usd: 0 }];
    const h = host({ writeSummary: async () => answers.shift()! });
    const note = await begin(h);
    await finish(h, note);
    for (const want of [SUMMARY.sources, SUMMARY.sources, []]) {
      expect((await until(note, "ready")).summary.sources).toEqual(want);
      if (answers.length) await h.call("notes.rec.retry", { note, what: "summary" });
    }
  });

  test("a correction asks for no new summary; the next one is made with it", async () => {
    const read: string[] = [];
    const h = host({ writeSummary: async (rec) => (read.push(fullText(rec)), { summary: SUMMARY, usd: 0 }) });
    const note = await begin(h);
    await finish(h, note);
    await until(note, "ready");
    expect(await h.call("notes.rec.fix", { note, n: 1, text: "words one" })).toEqual({ ok: true, n: 1, fixed: "words one" });
    await Bun.sleep(10);
    expect(read).toHaveLength(1);
    await h.call("notes.rec.retry", { note, what: "summary" });
    await until(note, "ready");
    expect(read[1]).toContain("words one");
    expect(readRecording(note).segs[0]).toMatchObject({ text: "words 1", fixed: "words one" });
    expect(await h.call("notes.rec.fix", { note, n: 1, text: null })).toEqual({ ok: true, n: 1, fixed: null });
  });

  test("over the cap it waits, and 'Write it anyway' goes on at once", async () => {
    const h = host({ writeText: async (rec) => (rec.overCap ? fill(rec) : { state: "waiting", why: "cap" }) });
    const note = await begin(h);
    await finish(h, note);
    expect((await until(note, "waiting")).why).toBe("cap");
    expect(await h.call("notes.rec.retry", { note, what: "text", overCap: true })).toEqual({ state: "writing", ended: "owner" });
    expect(await until(note, "ready")).toMatchObject({ overCap: true, summary: { state: "done" } });
  });

  test("without a key it is tried again every five minutes, and starts by itself once there is one", async () => {
    let key = false, tries = 0;
    const h = ticking({ writeText: async (rec) => (tries++, key ? fill(rec) : { state: "waiting", why: "no-key" }) });
    record();
    finishRecording(NOTE, () => "writing", clock);
    await h.tick();
    expect(readRecording(NOTE)).toMatchObject({ state: "waiting", why: "no-key" });
    key = true;
    clock += REC_RETRY_EVERY_MS - 1;
    await h.tick();
    expect(tries).toBe(1);
    clock += 1;
    await h.tick();
    expect(tries).toBe(2);
    expect(readRecording(NOTE)).toMatchObject({ state: "ready", why: null, segs: [{ text: "words 1" }] });
  });

  test("a step that throws never loses the recording", async () => {
    const h = host({ writeText: async () => { throw new Error("boom"); } });
    const note = await begin(h);
    await finish(h, note);
    expect((await until(note, "waiting")).why).toBe("retry");
    expect(segmentAudio(note, 1)?.bytes).toBe(2);
    expect(h.logs.join()).toContain("boom");
  });

  test("a browser that comes back while the text is being written: it goes on recording, and the text is made of everything", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const seen: number[] = [];
    const h = ticking({ writeText: async (rec) => { seen.push(rec.segs[0]!.bytes); if (seen.length === 1) await gate; return fill(rec); } });
    record();
    clock += REC_IDLE_MS;
    const working = h.tick(); // silent for ten minutes: it ends, and its text is started
    expect(readRecording(NOTE)).toMatchObject({ state: "writing", ended: "idle" });
    const late = { note: NOTE, seg: 1, part: 2, at: 1000, ms: 6000, mime: "audio/webm", staged: stagePart(Buffer.from("bb")) };
    expect(await h.handlers["notes.rec.part"](late)).toMatchObject({ ok: true, state: "recording" });
    release();
    await working;
    expect(readRecording(NOTE)).toMatchObject({ state: "recording", segs: [{ state: "new", text: null }] });
    await h.handlers["notes.rec.state"]({ note: NOTE, action: "finish" });
    await h.tick();
    expect(readRecording(NOTE)).toMatchObject({ state: "ready", segs: [{ text: "words 1" }] });
    expect(seen).toEqual([2, 4]);
  });
});

describe("a restart", () => {
  test("in the middle of a recording does not end it, however long the host was away", async () => {
    const h = host();
    const note = await begin(h);
    h.stop();
    clock += 5 * HOUR;
    const g = host();
    expect(readRecording(note).state).toBe("recording");
    expect(g.h.isRecording()).toBe(true);
    expect(await part(g, note, 1, 2, "bb")).toMatchObject({ ok: true, repeated: false, state: "recording" });
    await g.call("notes.rec.state", { note, action: "pause" });
    g.stop();
    clock += 5 * HOUR;
    host();
    expect(readRecording(note)).toMatchObject({ state: "paused", ended: null });
  });

  test.each(["writing", "waiting", "summarising"] as const)("goes on from %s", async (state) => {
    const never = new Promise<never>(() => {});
    const h = host({ writeText: () => never, writeSummary: () => never });
    const note = await begin(h);
    await finish(h, note);
    updateRecording(note, ["writing"], (r) => {
      r.state = state;
      if (state === "waiting") r.why = "no-key";
      if (state === "summarising") Object.assign(r.segs[0]!, { state: "done", text: "words 1", usd: 0.01 });
    });
    h.stop();
    const g = host();
    expect(await until(note, "ready")).toMatchObject({ summary: { state: "done" } });
    expect(g.calls).toEqual({ text: state === "summarising" ? 0 : 1, summary: 1 });
  });

  test("a stopped host writes nothing more, so two hosts never write the same recording", async () => {
    let answer = (_: SummaryResult) => {};
    const h = host({ writeSummary: () => new Promise<SummaryResult>((r) => { answer = r; }) });
    const note = await begin(h);
    await finish(h, note);
    await until(note, "summarising");
    h.stop();
    answer({ summary: SUMMARY, usd: 1 });
    await Bun.sleep(5);
    expect(readRecording(note)).toMatchObject({ state: "summarising", summary: { state: "none" } });
  });
});

describe("private projects", () => {
  test("nothing is sent before the owner's click, also not after a restart", async () => {
    const h = host({ isPrivate: (p) => p === "-secret" });
    const note = await begin(h, { project: "-secret" });
    expect(await finish(h, note)).toEqual({ state: "held", ended: "owner" });
    h.stop();
    const g = host();
    await Bun.sleep(10);
    expect(readRecording(note)).toMatchObject({ state: "held", why: "private" });
    expect(h.calls.text + g.calls.text).toBe(0);
    await g.call("notes.rec.retry", { note, what: "text" });
    await until(note, "ready");
    expect(g.calls).toEqual({ text: 1, summary: 1 });
  });

  test("an unreadable list of private projects holds it", async () => {
    const h = host({ isPrivate: () => { throw new Error("config broken"); } });
    const note = await begin(h);
    expect((await finish(h, note)).state).toBe("held");
  });

  test("which project keys are private", () => {
    const config = { privateProjects: ["/Users/u/client"], hiddenProjects: ["/Users/u/old.site"] } as unknown as Config;
    for (const key of ["-Users-u-client", "-Users-u-client-api", "-Users-u-old-site"]) expect([key, isPrivateProject(key, config)]).toEqual([key, true]);
    for (const key of ["_global", "-Users-u", "-Users-u-clients", "-Users-u-app"]) expect([key, isPrivateProject(key, config)]).toEqual([key, false]);
  });
});

describe("the trash", () => {
  test("a running recording keeps its note out of the trash; no text is written for a trashed note until it is back", async () => {
    const h = host({ writeText: undefined });
    const note = await begin(h);
    expect(await reasonOf(() => h.call("notes.trash", { id: note }))).toBe("conflict:rec-active");
    await finish(h, note);
    await h.call("notes.trash", { id: note });
    h.stop();
    const g = host();
    await Bun.sleep(10);
    expect(g.calls.text).toBe(0);
    expect(readRecording(note).trashedAt).not.toBeNull();
    await g.call("notes.restore", { id: note });
    expect(await until(note, "ready")).toMatchObject({ trashedAt: null, audio: "kept" });
  });

  test("the audio goes after 30 days, not before; the text stays", async () => {
    const h = host();
    const note = await begin(h);
    await finish(h, note);
    await until(note, "ready");
    await h.call("notes.trash", { id: note });
    h.stop();
    clock += REC_TRASH_KEEP_MS - 1;
    host().stop();
    expect(readRecording(note).audio).toBe("kept");
    clock += 1;
    host().stop();
    expect(readRecording(note)).toMatchObject({ audio: "deleted", segs: [{ text: "words 1" }] });
  });

  test("a start that fails leaves no empty note", async () => {
    const h = host();
    await begin(h);
    expect(await reasonOf(() => h.call("notes.rec.start", {}))).toBe("conflict:rec-active");
    expect((await h.call("notes.list", {})).total).toBe(1);
  });
});

test("a recorded note is not handed to a manager as the owner's own words", async () => {
  const h = host();
  const note = await begin(h);
  expect(await reasonOf(() => h.call("notes.summarise", { id: note }))).toBe("conflict:");
});

test("the real text and summary steps, over fakes for the provider and Claude: what was said ends up in the note", async () => {
  const provider = (async (url: string) => Response.json(url.endsWith("/audio/transcriptions") ? { text: "We ship on Friday" } : { data: [{ id: "gpt-transcribe" }] })) as unknown as typeof fetch;
  const text: RecTextDeps = {
    // a local address: the test guard refuses any other, also with a fake fetch
    config: () => ({ ...loadConfigSync(), speech: { auto: false, listen: ["openai"], baseUrls: { openai: "http://127.0.0.1:9/v1" } } }) as unknown as Config, key: async (id) => (id === "openai" ? "test-only-key" : null),
    health: new SpeechHealth(), usage: () => {}, rows: async () => [], log: () => {}, fetch: provider,
  };
  let prompt = "";
  const run: OneshotRun = async (_argv, o) => {
    prompt = o.stdin;
    const answer = { title: "Budget talk", discussed: [{ text: "The budget", segs: [1, 7] }], decisions: [], tasks: [] };
    return { code: 0, stdout: JSON.stringify({ result: "", structured_output: answer, total_cost_usd: 0.02 }), stderr: "" };
  };
  const h = host({
    price: () => priceNow(text), writeText: (rec, signal) => writeText(rec, { ...text, signal }),
    writeSummary: (rec, signal) => writeSummary(rec, { config: loadConfigSync, claudeBin: "claude", log: (l) => h.logs.push(l), signal, run }),
  });
  expect((await h.call("notes.rec.active", {})).price).toMatchObject({ provider: "OpenAI" });
  const note = await begin(h);
  await finish(h, note);
  expect(await until(note, "ready")).toMatchObject({ segs: [{ state: "done", text: "We ship on Friday" }], summary: { state: "done", usd: 0.02, sources: [{ text: "The budget", segs: [1] }] } });
  expect(prompt).toContain("We ship on Friday");
  expect(await bodyOf(h, note)).toStartWith("## Summary\n\n- The budget");
});

test("the block is found by its hash, wherever it stands", () => {
  const block = summaryBlock({ title: "", discussed: [], decisions: [], tasks: [{ text: "a\n- [ ] b", who: null }], sources: [] });
  expect(block).toBe("## Summary\n\nNo main points were found.\n\n## Action items\n\n- [ ] a - [ ] b");
  const body = `## Summary\n\nmine\n\n${block}\n\nend`;
  expect(placeBlock(body, "NEW", blockHash(block))).toBe("## Summary\n\nmine\n\nNEW\n\nend");
  expect(placeBlock("", block, null)).toBe(`${block}\n`);
});
