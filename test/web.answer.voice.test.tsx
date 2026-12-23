// A note between work steps and the report that closes the work must read as two different things, live and after a reload.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { voicesOf, type Spoken } from "../src/web/lib/answer.voice.ts";
import type { ChatMessage, ToolCall } from "../src/web/lib/managers.model.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const u = (id: string, text = "go"): ChatMessage => ({ id, role: "user", text, toolIds: [] });
const a = (id: string, text: string, ...toolIds: string[]): ChatMessage => ({ id, role: "assistant", text, toolIds, toolAt: Object.fromEntries(toolIds.map((t) => [t, text.length])) });
const WORK = [u("u1"), a("m1", "I will check.", "t1"), a("m2", "", "t2"), a("m3", "Now the fix.", "t3"), a("m4", "All done.")];
const foot = (afterId: string, over: { isError?: boolean } = {}) => ({ afterId, costUsd: 0, durationMs: 10, isError: false, ...over });
const of = (items: Spoken[], footers: { afterId: string; isError?: boolean; cutBy?: string }[] = [], running = false) => Object.fromEntries(voicesOf(items, footers, running));

describe("voicesOf", () => {
  test("note, steps, then report; only the first note of the turn leads", () => {
    expect(of(WORK)).toEqual({ m1: ["lead"], m3: ["note"], m4: ["report"] });
  });
  test("a text between two calls of one message is a note", () => {
    const m: ChatMessage = { id: "m", role: "assistant", text: "one. two.", toolIds: ["t1", "t2"], toolAt: { t1: 4, t2: 9 } };
    expect(of([u("u1"), m, a("n", "End.")])).toEqual({ m: ["lead", "note"], n: ["report"] });
  });
  test("an answer without calls is plain", () => {
    expect(of([u("u1"), a("m1", "Hello.")])).toEqual({ m1: ["plain"] });
  });
  test("two turns in one reply, split by their footer", () => {
    const items = [u("u1"), a("m1", "Handing over.", "t1"), a("m2", "Waiting."), a("m3", "Checking.", "t2"), a("m4", "Finished.")];
    expect(of(items, [foot("m2"), foot("m4")])).toEqual({ m1: ["lead"], m2: ["report"], m3: ["lead"], m4: ["report"] });
    expect(of([u("u1"), a("m1", "Hi."), a("m2", "Checking.", "t2"), a("m3", "Finished.")], [foot("m1")])).toEqual({ m1: ["plain"], m2: ["lead"], m3: ["report"] });
  });
  test("a running turn has no report until it ends", () => {
    expect(of(WORK, [], true).m4).toEqual(["plain"]);
    expect(of(WORK, [foot("m4")], true).m4).toEqual(["report"]);
  });
  test("a stopped or failed turn keeps its notes and gets no report", () => {
    const stop: ChatMessage = { id: "s", role: "notice", text: "[Request interrupted by user]", toolIds: [] };
    expect(of([...WORK.slice(0, 4), stop])).toEqual({ m1: ["lead"], m3: ["note"] });
    expect(of([...WORK, stop]).m4).toEqual(["plain"]);
    expect(of(WORK, [foot("m4", { isError: true })]).m4).toEqual(["plain"]);
  });
  test("the transcript reads the same as live", () => {
    const item = (id: string, role: "user" | "assistant", text: string, tools: string[] = []): UiMessage => ({ id, role, ts: null, text, tools });
    const items = [item("u1", "user", "go"), item("m1", "assistant", "I will check.", ["Bash"]), item("m2", "assistant", "", ["Bash"]),
      item("m3", "assistant", "Now the fix.", ["Edit"]), item("m4", "assistant", "All done."), item("u2", "user", "thanks"), item("m5", "assistant", "Welcome.")];
    expect(of(items)).toEqual({ ...of(WORK), m5: ["plain"] });
  });
});

const tools: Record<string, ToolCall> = Object.fromEntries(["t1", "t2", "t3"].map((id) => [id, { id, name: "Bash", input: { command: "ls" }, status: "done" }]));
const view = (messages: ChatMessage[], footers: ChatView["footers"] = []): ChatView => {
  const base = emptyView();
  return { ...base, chat: { ...base.chat, messages, tools }, footers };
};
const earlier = { items: [] as UiMessage[], before: null, loading: false, error: null };
const thread = (v: ChatView, running: boolean, items: UiMessage[] = []) =>
  <ChatThread view={v} earlier={{ ...earlier, items }} onLoadEarlier={() => {}} hasTranscript={false} pending={NONE} onDismissPending={() => {}} running={running} />;
const NONE: never[] = [];
const count = (html: string, part: string) => html.split(part).length - 1;

describe("the chat", () => {
  let restore = () => {};
  const real = globalThis.fetch;
  beforeAll(() => {
    restore = installTinyDom();
    globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
  });
  afterAll(async () => { setCurrentLang("en"); globalThis.fetch = real; await Bun.sleep(20); restore(); });

  test("marks notes and report; the label is shown once and is not copied", () => {
    const html = renderToStaticMarkup(thread(view(WORK), false));
    expect(count(html, 'data-voice="note"')).toBe(2);
    expect(count(html, 'data-voice="report"')).toBe(1);
    expect(count(html, "lucide-notebook-pen")).toBe(1);
    expect(count(html, "Working note")).toBe(2); // the second one for a screen reader only
    expect(html).toContain('<span class="sr-only select-none">Working note</span>');
    expect(html).toContain("All done.");
  });
  test("a plain answer has no label", () => {
    const html = renderToStaticMarkup(thread(view([u("u1"), a("m1", "Hello.")]), false));
    expect(html).not.toContain("data-voice");
    expect(html).not.toContain("Report");
  });
  test("transcript rows look like live ones", () => {
    const items: UiMessage[] = [{ id: "u1", role: "user", ts: null, text: "go", tools: [] }, { id: "m1", role: "assistant", ts: null, text: "I will check.", tools: ["Bash"] }, { id: "m2", role: "assistant", ts: null, text: "All done.", tools: [] }];
    const html = renderToStaticMarkup(thread(view([]), false, items));
    expect(count(html, 'data-voice="note"')).toBe(1);
    expect(count(html, 'data-voice="report"')).toBe(1);
  });
  test("a kept row is drawn again when its turn ends, in Indonesian too", () => {
    const box = tinyBox();
    const root = createRoot(box);
    const running = view(WORK);
    flushSync(() => root.render(thread(running, true)));
    expect(markupOf(box)).toContain("Working note");
    expect(markupOf(box)).not.toContain("Report");
    flushSync(() => root.render(thread({ ...running, footers: [foot("m4")] }, false)));
    expect(markupOf(box)).toContain("Report");
    setCurrentLang("id");
    flushSync(() => root.render(thread({ ...running, footers: [foot("m4")] }, false)));
    expect(markupOf(box)).toContain("Catatan kerja");
    expect(markupOf(box)).toContain("Laporan");
    expect(markupOf(box)).not.toContain("Working note");
    flushSync(() => root.unmount());
    setCurrentLang("en");
  });
});
