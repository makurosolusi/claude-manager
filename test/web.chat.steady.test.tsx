import { describe, expect, test } from "bun:test";
import { Fragment, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { emptyView, reduceView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { PendingBubbles } from "../src/web/components/workspace.chat.pending.tsx";
import { DelegatedCard } from "../src/web/components/workspace.delegation.tsx";

const noop = () => {};
const earlier = { items: [], before: null, loading: false, error: null } as never;

/** A row of the list: what React knows it by (its keys and places down from the `<ol>`), its `data-move`, and its drawing. */
interface Row { id: string; move?: string; hero?: string; html: string }

function rowsOf(node: ReactNode, path: string): Row[] {
  if (Array.isArray(node)) return node.flatMap((child, i) => rowsOf(child, `${path}/${isValidElement(child) && child.key !== null ? child.key : i}`));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  if (node.type === Fragment) return rowsOf(node.props.children as ReactNode, path);
  if (node.type === PendingBubbles) return rowsOf(PendingBubbles(node.props as never), path);
  return [{ id: path, move: node.props["data-move"] as string | undefined, hero: node.props["data-hero"] as string | undefined, html: renderToStaticMarkup(node) }];
}

function draw(view: ChatView, over: Partial<Parameters<typeof ChatThread>[0]> = {}): Row[] {
  let rows: Row[] = [];
  const Probe = () => {
    const list = ChatThread({ view, earlier, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: true, ...over });
    rows = rowsOf((list.props as { children: ReactNode }).children, "ol");
    return list;
  };
  renderToStaticMarkup(<Probe />);
  return rows;
}

const play = (events: object[], from: ChatView = emptyView()): ChatView => events.reduce<ChatView>((v, ev) => reduceView(v, ev as never), from);
const asked = { type: "user", uuid: "u1", text: "check it" };
const call = (msgId: string, id: string) => ({ type: "message", msgId, text: "", toolUses: [{ id, name: "Bash", input: { command: `run-${id}` } }] });
const result = (toolUseId: string) => ({ type: "tool_result", toolUseId, ok: true, summary: "ok" });
const slotOf = (rows: Row[]) => rows.find((r) => r.id.endsWith("/live"));
const groups = (rows: Row[]) => rows.filter((r) => r.html.includes("work step"));
const textRow = (rows: Row[]) => rows.find((r) => r.html.includes("Found it."))!;

describe("the chat keeps its place while a turn runs", () => {
  test("call, result, text, call: one live slot throughout, and the calls stay in their rows", () => {
    const steps = [
      [asked, call("m1", "c1")],
      [result("c1")],
      [{ type: "delta", msgId: "m2", text: "Found it." }],
      [{ type: "message", msgId: "m2", text: "Found it.", toolUses: [] }],
      [call("m3", "c2")],
      [result("c2"), call("m4", "c3")],
    ];
    let view = emptyView();
    const seen = steps.map((events) => draw((view = play(events, view))));
    for (const rows of seen) {
      expect(slotOf(rows)!.id).toBe(slotOf(seen[0]!)!.id);
      expect(rows.at(-1)).toBe(slotOf(rows)!);
      expect(groups(rows)[0]!.id).toBe(groups(seen[0]!)[0]!.id);
    }
    // The finished step's row stays until the next step.
    expect(seen[1]!.map((r) => r.html).join()).toContain("run-c1");
    const last = seen.at(-1)!;
    expect(groups(last)).toHaveLength(2);
    expect(groups(last)[1]!.id).toBe(groups(seen[4]!)[1]!.id);
    expect(groups(last)[1]!.html).toContain("2 work steps");
    expect(groups(last)[1]!.html).toContain("run-c3");
    expect(last.map((r) => r.html).join()).not.toContain("run-c1");
  });

  test("streamed text and its finished row carry the same data-move, speaker included", () => {
    const streaming = play([asked, { type: "delta", msgId: "m1", text: "Found it." }]);
    const before = textRow(draw(streaming));
    const after = textRow(draw(play([{ type: "message", msgId: "m1", text: "Found it.", toolUses: [] }], streaming)));
    expect([before.move, after.move]).toEqual(["m1", "m1"]);
    expect(draw(streaming).map((r) => r.move)).toEqual(["u1", "m1", undefined]);
    expect(before.html).toContain("Claude");
    expect(after.html).toContain("Claude");
  });

  test("a pending message stands above the live slot and keeps its name once confirmed", () => {
    const view = play([asked, { type: "message", msgId: "m1", text: "Working on it.", toolUses: [] }]);
    const pending = [{ key: "k2", uuid: "u2", text: "and this" }];
    const before = draw(view, { pending });
    expect(before.map((r) => r.move)).toEqual(["u1", "m1", "k2", undefined]);
    expect(before[2]!.hero).toBe("sent");
    const after = draw(play([{ type: "user", uuid: "u2", text: "and this" }], view), { pending });
    expect(after.map((r) => r.move)).toEqual(["u1", "m1", "k2", undefined, undefined]);
    expect(after[2]!.html).toContain("and this");
  });

  test("the last rows never start at the size hint's height: a finished answer is laid out at once (T-1526)", () => {
    const view = play([asked, { type: "message", msgId: "m1", text: "Found it.", toolUses: [] }]);
    const html = textRow(draw(view)).html.replaceAll("&amp;", "&");
    expect(html).toContain("[content-visibility:auto]");
    expect(html).toContain("[contain:content]");
    expect(html).toContain("[&:nth-last-child(-n+12)]:[content-visibility:visible]");
  });

  test("an idle finished chat has no slot; a helper still working keeps one", () => {
    const view = play([asked, { type: "message", msgId: "m1", text: "Done.", toolUses: [] }]);
    expect(slotOf(draw(view, { running: false }))).toBeUndefined();
    const helper = { taskId: "t1", type: "coder", status: "running", startedAt: "2026-12-05T10:00:00.000Z", description: "x", toolUseId: "tu1" } as WorkerView;
    expect(slotOf(draw({ ...view, workerViews: [helper] }, { running: false }))!.html).toContain("Waiting for 1 helper");
  });

  test("a helper's card has one status line, whether it shows the step or the note", () => {
    const task = { id: "tu1", name: "Agent", input: { subagent_type: "coder", description: "Build it" }, status: "running" as const };
    const worker = { taskId: "t1", type: "coder", status: "running", startedAt: "2026-12-05T10:00:00.000Z", description: "x", toolUseId: "tu1", lastTool: "Edit" } as WorkerView;
    const note = { taskId: "t1", status: "completed", summary: "Agent is waiting on its own background work", result: null, tokens: null, tools: null, ms: null };
    const lines = (notes?: Map<string, typeof note>) => renderToStaticMarkup(<DelegatedCard call={task} worker={worker} ctx={{ notes }} />).split("</summary>")[0]!.match(/truncate text-xs/g)!.length;
    // The task's line and one for what goes on: the note takes the step's line, it does not add one.
    expect([lines(), lines(new Map([["tu1", note]]))]).toEqual([2, 2]);
  });
});
