// An answer looks the same live and from the transcript: one component draws both (IMPROVE K12). What the two sides did differently by mistake.
import { describe, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import { emptyView, reduceView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";

// test-only fixtures
const noop = () => {};
const said = (id: string, role: "user" | "assistant", text: string, over: Partial<UiMessage> = {}): UiMessage => ({ id, role, ts: null, text, tools: [], ...over });
const steps = (...ids: string[]): Partial<UiMessage> => ({ tools: ids.map(() => "Bash"), steps: ids.map((id) => ({ id, name: "Bash", input: { command: `echo ${id}` } })) });
const draw = (items: UiMessage[], view: ChatView = emptyView(), over: Partial<ComponentProps<typeof ChatThread>> = {}) =>
  renderToStaticMarkup(<ChatThread view={view} earlier={{ items, before: null, loading: false, error: null }} onLoadEarlier={noop} hasTranscript pending={[]} onDismissPending={noop} running={false} {...over} />);
const live = (...events: object[]) => events.reduce((v: ChatView, ev) => reduceView(v, ev as never), emptyView());
/** The rows of the conversation, as their markup. */
const rows = (html: string) => html.match(/<li id="msg-[\s\S]*?(?=<li id="msg-|<\/ol>)/g) ?? [];

describe("an earlier answer", () => {
  test("its text, steps and hand-off are the very markup of the live one", () => {
    const text = "Here is **what** I did.";
    const agent = { subagent_type: "coder", description: "Build the form" };
    const view = live(
      { type: "user", uuid: "u1", text: "Go" },
      { type: "message", msgId: "m1", text, toolUses: [{ id: "c1", name: "Bash", input: { command: "echo c1" } }, { id: "a1", name: "Agent", input: agent }] },
      { type: "tool_result", toolUseId: "c1", isError: false }, { type: "tool_result", toolUseId: "a1", isError: false },
      { type: "message", msgId: "m2", text: "Done.", toolUses: [] },
    );
    const old = draw([said("u1", "user", "Go"), said("m1", "assistant", text, { ...steps("c1"), tools: ["Bash", "Agent"], agents: [{ id: "a1", input: agent }] }), said("m2", "assistant", "Done.")]);
    /** Without what only a live answer has: who answers, over its first message. */
    const parts = (html: string) => { const row = rows(html).find((r) => r.startsWith('<li id="msg-m1"'))!; return row.slice(row.indexOf('<div data-voice="note"')); };
    expect(parts(old)).toContain("1 work step");
    expect(parts(old)).toContain("Build the form");
    expect(parts(old)).toBe(parts(draw([], view)));
  });

  test("a failed step keeps its mark, as the live one has it", () => {
    const view = live(
      { type: "user", uuid: "u1", text: "Go" },
      { type: "message", msgId: "m1", text: "Ran it.", toolUses: [{ id: "c1", name: "Bash", input: { command: "echo c1" } }] },
      { type: "tool_result", toolUseId: "c1", isError: true, preview: "Exit code 1" },
    );
    const failed: Partial<UiMessage> = { tools: ["Bash"], steps: [{ id: "c1", name: "Bash", input: { command: "echo c1" }, status: "error", preview: "Exit code 1" }] };
    const old = draw([said("u1", "user", "Go"), said("m1", "assistant", "Ran it.", failed)]);
    const group = (html: string) => { const row = rows(html).find((r) => r.startsWith('<li id="msg-m1"'))!; return row.slice(row.indexOf('<div data-voice="note"'), row.indexOf("</button></div>")); };
    expect(group(old)).toContain("1 note");
    expect(group(old)).not.toContain('aria-label="done"');
    expect(group(old)).toBe(group(draw([], view)));
  });

  test("can be found and jumped to by its id, as a live one can", () => {
    expect(draw([said("u1", "user", "Go"), said("m1", "assistant", "First"), said("m2", "assistant", "Second")]).match(/id="msg-[^"]+"/g)).toEqual(['id="msg-u1"', 'id="msg-m1"', 'id="msg-m2"']);
  });

  test("one after a helper's report has its own heading, as a live one has", () => {
    const report = "<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n<summary>Agent \"Build\" completed</summary>\n</task-notification>";
    const heads = (html: string) => html.match(/<h2/g)?.length;
    const view = live({ type: "user", uuid: "u1", text: "Go" }, { type: "message", msgId: "m1", text: "I wait.", toolUses: [] }, { type: "user", uuid: "n1", text: report }, { type: "message", msgId: "m2", text: "It is built.", toolUses: [] });
    expect(heads(draw([], view))).toBe(3);
    expect(heads(draw([said("u1", "user", "Go"), said("m1", "assistant", "I wait."), said("n1", "user", report), said("m2", "assistant", "It is built.")]))).toBe(3);
  });

  test("blank text before its steps leaves no empty paragraph", () => {
    const html = draw([said("m1", "assistant", "\n\n", steps("c1"))]);
    expect(html).toContain("1 work step");
    expect(html).not.toContain("gap-3");
  });

  test("steps the transcript only counts are said between the text and the hand-off", () => {
    const html = draw([said("m1", "assistant", "Text", { tools: ["Bash", "Read", "Agent"], agents: [{ id: "a1", input: { subagent_type: "coder", description: "Build" } }] })]);
    expect(html).toMatch(/Text[\s\S]*Used 2 tools[\s\S]*Build/);
  });
});

describe("his own earlier message", () => {
  const image = { key: "k1", mediaType: "image/png" } as never;
  const sent = (uuid: string) => [{ key: "p1", text: "Look at this", uuid, images: [{ ...(image as object), name: "login.png" }] }] as never;
  test("shows its picture by the name it was sent with", () => {
    const items = [said("u1", "user", "Look at this", { images: [image] })];
    /** His stored message alone: one on its way stands after it, in a row without an id. */
    const stored = (html: string) => html.split("<li><div")[0]!;
    expect(stored(draw(items))).toContain("k1");
    expect(stored(draw(items))).not.toContain("login.png");
    expect(stored(draw(items, emptyView(), { pending: sent("u1") }))).toContain("login.png");
  });
  test("is not shown a second time as one on its way", () => {
    const count = (html: string) => html.split("Look at this").length - 1;
    const items = [said("u1", "user", "Look at this")];
    expect(count(draw(items, emptyView(), { pending: sent("u1") }))).toBe(count(draw(items)));
    expect(count(draw(items, emptyView(), { pending: sent("u2") }))).toBeGreaterThan(count(draw(items)));
  });
});
