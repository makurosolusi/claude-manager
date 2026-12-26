// Every report and message says when it came out: clock and age, also after a reload; an unknown time says nothing.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import type { PendingSend } from "../src/web/components/manager.session.actions.tsx";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import type { ChatMessage, ToolCall } from "../src/web/lib/managers.model.ts";
import { stampOf } from "../src/web/lib/stamp.ts";

const NOW = new Date(2026, 11, 26, 15, 0).getTime();
const iso = (month: number, day: number, hour: number, min = 0) => new Date(2026, month, day, hour, min).toISOString();

describe("stampOf", () => {
  test("today: the clock and the age", () => {
    expect(stampOf(iso(11, 26, 11, 22), NOW)).toMatchObject({ when: "11:22 AM", age: "3h ago" });
  });
  test("yesterday says so; three days ago names the day", () => {
    expect(stampOf(iso(11, 25, 11, 22), NOW)).toMatchObject({ when: "Yesterday 11:22 AM", age: "1d ago" });
    expect(stampOf(iso(11, 23, 11, 22), NOW)).toMatchObject({ when: "Dec 23, 11:22 AM", age: "3d ago" });
  });
  test("from seven days on: date and time, no age", () => {
    expect(stampOf(iso(11, 10, 11, 22), NOW)).toMatchObject({ when: "Dec 10, 11:22 AM", age: null });
  });
  test("Indonesian words", () => {
    setCurrentLang("id");
    expect(stampOf(iso(11, 25, 11, 22), NOW)).toMatchObject({ when: "Kemarin 11:22", age: "1 hari lalu" });
    setCurrentLang("en");
  });
  test("an unknown or broken time is nothing", () => {
    expect(stampOf(null, NOW)).toBeNull();
    expect(stampOf(undefined, NOW)).toBeNull();
    expect(stampOf("soon", NOW)).toBeNull();
  });
});

const tools: Record<string, ToolCall> = { t1: { id: "t1", name: "Bash", input: { command: "ls" }, status: "done" } };
const thread = (messages: ChatMessage[], items: UiMessage[] = [], running = false, streaming: Record<string, { text: string; thinking: string }> = {},
  footers: ChatView["footers"] = [], only?: number, pending: PendingSend[] = []) => {
  const base = emptyView();
  return renderToStaticMarkup(
    <ChatThread view={{ ...base, chat: { ...base.chat, messages, tools, streaming }, footers }} earlier={{ items, before: null, loading: false, error: null }}
      onLoadEarlier={() => {}} hasTranscript={false} pending={pending} onDismissPending={() => {}} running={running} only={only} />,
  );
};
const times = (html: string) => [...html.matchAll(/<time dateTime="([^"]+)"/g)].map((m) => m[1]);
const AT = Date.now() - 5 * 60_000;
const ISO = new Date(AT).toISOString();
const his: ChatMessage = { id: "u1", role: "user", text: "go", toolIds: [] };
const work: ChatMessage = { id: "m1", role: "assistant", text: "I will check.", toolIds: ["t1"], toolAt: { t1: 13 } };
const report: ChatMessage = { id: "m2", role: "assistant", text: "All done.", toolIds: [] };
const saved = (m: ChatMessage, ts: string | null): UiMessage => ({ id: m.id, role: m.role, ts, text: m.text, tools: m.toolIds.map(() => "Bash") });

describe("times in the chat", () => {
  beforeAll(() => setCurrentLang("en"));
  afterAll(() => setCurrentLang("en"));

  test("a report says its clock and age in its header", () => {
    const html = thread([his, work, { ...report, at: AT }]);
    expect(html).toContain('data-voice="report"');
    expect(times(html)).toEqual([ISO]);
    expect(html).toContain("5m ago");
  });
  test("a reload keeps the time, from the transcript", () => {
    expect(times(thread([], [his, work, report].map((m) => saved(m, m === report ? ISO : null))))).toEqual([ISO]);
  });
  test("a live message without a time takes the transcript's, found by its message id", () => {
    const asked = new Date(AT - 60_000).toISOString();
    // His own entry has one id in both, so the earlier items are cut there; the answer's differ.
    expect(times(thread([his, work, report], [saved(his, asked), { ...saved(report, ISO), id: "entry-uuid", mid: report.id }]))).toEqual([asked, ISO]);
  });
  test("words after a report, in a later turn, say their own time", () => {
    const later = new Date(AT + 60_000).toISOString();
    const note: ChatMessage = { id: "n1", role: "user", text: "[claude-manager] a helper finished", toolIds: [] };
    const merged: ChatMessage = { id: "m3", role: "assistant", text: "Merged it now.", toolIds: [], at: AT + 60_000 };
    const foot = (afterId: string) => ({ afterId, costUsd: 0, durationMs: 10, isError: false });
    const html = thread([his, work, { ...report, at: AT }, note, merged], [], false, {}, [foot("m2"), foot("m3")]);
    expect(times(html)).toEqual([ISO, later]);
    expect(html.indexOf(`dateTime="${later}"`)).toBeGreaterThan(html.indexOf('data-voice="report"'));
  });
  test("with one task chosen, the time stands on the first message still shown", () => {
    const hidden: ChatMessage = { id: "m1", role: "assistant", text: "Looked around.", toolIds: [] };
    const question: ChatMessage = { id: "m2", role: "assistant", text: "Shall I merge it?", toolIds: [], at: AT };
    const html = thread([his, hidden, question], [], false, {}, [], 5);
    expect(html).not.toContain("Looked around.");
    expect(times(html)).toEqual([ISO]);
  });
  test("a message still being sent shows when he sent it", () => {
    expect(times(thread([], [], false, {}, [], undefined, [{ key: "k", text: "go", at: AT }]))).toEqual([ISO]);
    expect(times(thread([], [], false, {}, [], undefined, [{ key: "k", text: "go" }]))).toEqual([]);
  });
  test("no time known, nothing shown", () => {
    expect(times(thread([his, work, report]))).toEqual([]);
    expect(times(thread([], [his, work, report].map((m) => saved(m, null))))).toEqual([]);
  });
  test("a plain answer and his own message each say it once", () => {
    const answer: ChatMessage = { ...report, at: AT };
    expect(times(thread([{ ...his, at: AT }, answer]))).toEqual([ISO, ISO]);
    expect(times(thread([], [saved(his, ISO), saved(report, ISO)]))).toEqual([ISO, ISO]);
  });
  test("words still being written have no time", () => {
    expect(times(thread([his], [], true, { m9: { text: "Writing", thinking: "" } }))).toEqual([]);
  });
});
