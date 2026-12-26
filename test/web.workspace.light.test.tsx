// Long chats stay light (#380): counted, not timed. What a finished message costs while another one is written, and what an idle page asks.
import { afterAll, afterEach, beforeAll, describe, expect, jest, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import { emptyView, reduceView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread, type Crew } from "../src/web/components/workspace.chat.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import * as toolLine from "../src/web/lib/chat.tool.line.ts";
import { createBatch, type FrameClock } from "../src/web/lib/draw.batch.ts";
import { alike } from "../src/web/lib/draw.kept.ts";
import { useManagerRows } from "../src/web/lib/managers.list.store.ts";
import * as inline from "../src/web/lib/markdown.inline.ts";
import { shellListDelay, useShells } from "../src/web/lib/shells.client.ts";
import { closeManagersSocket, useManagersSocket } from "../src/web/lib/use.managers.ts";
import { useRecents } from "../src/web/lib/workspace.use.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";
import type { Board } from "../src/board/board.types.ts";
import type { RequestCard } from "../src/board/request.card.types.ts";
import * as cardModule from "../src/web/components/request.card.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { useRequestCards } from "../src/web/lib/request.cards.use.ts";

let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
const roots: Root[] = [];
afterEach(() => { flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }); });
afterAll(async () => { closeManagersSocket(); await Bun.sleep(20); restore(); }); // React's own scheduler still looks at `window` once after the last unmount

/** A place on the page; `show` draws into it and returns what stands there. */
function place() {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  return Object.assign((node: ReactNode) => { flushSync(() => root.render(node)); return markupOf(box); }, { box });
}

// test-only fixtures
const noop = () => {};
const step = (v: ChatView, ev: object) => reduceView(v, ev as never);
const delta = (msgId: string, text: string, kind = "text") => ({ type: "delta", msgId, kind, text });
const worker = (status: string): WorkerView => ({ taskId: "t1", agentId: "a1", type: "coder", description: "Build the form", status, by: null, startedAt: "2026-12-05T10:00:00.000Z", lastTool: "Edit", unsafe: false, transcriptPath: null, toolUseId: "call-agent" } as WorkerView);
const answer = (i: number) => `Answer ${i} with \`code\`.\n\n| a | b |\n|---|---|\n| ${i} | two |\n\n- one\n- **two**`;
const exchange = (i: number): object[] => [
  { type: "user", uuid: `u${i}`, text: `Question ${i} about @src/part.ts`, at: i * 1_000 },
  { type: "message", msgId: `m${i}`, text: "", toolUses: [{ id: `c${i}`, name: "Bash", input: { command: "bun test" } }], at: i * 1_000 + 1 },
  { type: "tool_result", toolUseId: `c${i}`, isError: i % 4 === 0, preview: "Exit code 1", at: i * 1_000 + 2 },
  { type: "message", msgId: `n${i}`, text: answer(i), toolUses: [], at: i * 1_000 + 3 },
  { type: "turn_end", userMessageUuid: `u${i}`, isError: i % 5 === 0, costUsd: i, durationMs: 4_000, models: null },
];
const earlierItems: UiMessage[] = [
  { id: "e1", role: "user", ts: "2026-12-04T10:00:00.000Z", text: "An older question", tools: [] },
  { id: "e2", role: "assistant", ts: "2026-12-04T10:00:01.000Z", text: "An older **answer**", tools: ["Bash"], steps: [{ id: "s1", name: "Bash", input: { command: "ls" } }] } as UiMessage,
];
const crew = (over: Partial<Crew> = {}): Crew => ({ speaker: { role: "manager", nickname: "Max", title: "Manager", team: "Default", manager: true }, roster: ["coder"], pool: [], entries: [], onAsk: () => {}, onOpenWorker: () => {}, ...over });
type Extra = Partial<Parameters<typeof ChatThread>[0]>;
/** The chat as the page draws it: what it hands over anew on every render is new here too. */
const thread = (view: ChatView, running: boolean, extra: Extra = {}, items = earlierItems) => (
  <ChatThread view={view} earlier={{ items, before: null, loading: false, error: null }} onLoadEarlier={noop} hasTranscript pending={[]} onDismissPending={noop} running={running}
    crew={crew()} sys={{ approvals: [], deviceNames: {}, readOnly: false }} onRetry={() => {}} onRefill={() => {}} {...extra} />
);

describe("a finished message is drawn once", () => {
  test("no finished message is read or drawn again while an answer streams", () => {
    const show = place();
    let view = Array.from({ length: 20 }, (_, i) => exchange(i + 1)).flat().reduce(step, emptyView());
    view = step(view, { type: "user", uuid: "now", text: "Go on" });
    show(thread(view, true));
    const words = spyOn(inline, "inlineTokens");
    const steps = spyOn(toolLine, "groupSummary");
    try {
      const PIECES = 30;
      for (let i = 0; i < PIECES; i++) { view = step(view, delta("live", `piece${i} `)); show(thread(view, true)); }
      expect(words.mock.calls.filter(([text]) => !text.startsWith("piece0")).map(([text]) => text)).toEqual([]);
      expect(words.mock.calls.length).toBe(PIECES); // the streamed text itself, once per draw
      expect(steps).not.toHaveBeenCalled();
      // The next message lands: it is drawn, the others are not.
      words.mockClear();
      show(thread(step(view, { type: "message", msgId: "live", text: "It landed", toolUses: [] }), true));
      expect(words.mock.calls.map(([text]) => text)).toEqual(["It landed"]);
    } finally { words.mockRestore(); steps.mockRestore(); }
  });

  test("every step of a chat looks the same as when all rows are drawn anew", () => {
    const kept = place();
    const anew = place();
    /** The same facts in messages React and the rows have never seen, so nothing can be kept. */
    const fresh = (v: ChatView): ChatView => ({ ...v, chat: { ...v.chat, messages: v.chat.messages.map((m) => ({ ...m, never: Symbol() })) } });
    const freshItems = () => earlierItems.map((m) => ({ ...m, never: Symbol() }));
    const both = (v: ChatView, running: boolean, extra: () => Extra = () => ({})) => {
      const now = kept(thread(v, running, extra()));
      expect(now).toBe(anew(thread(fresh(v), running, extra(), freshItems())));
      return now;
    };
    let view = emptyView();
    const play = (evs: object[], running: boolean, extra?: () => Extra) => { for (const ev of evs) { view = step(view, ev); both(view, running, extra); } };
    for (const i of [1, 2, 3, 4, 5]) play(exchange(i), true);
    expect(both(view, false)).toContain("Question 3");

    // A hand-off whose worker starts, works and ends; the change history, the fate of a message and the closing card come later.
    play([{ type: "user", uuid: "u6", text: "Build it" }, delta("m6", "Let me think", "thinking"), delta("m6", "I will "), delta("m6", "hand it over.")], true);
    play([{ type: "message", msgId: "m6", text: "I will hand it over.", toolUses: [{ id: "call-agent", name: "Agent", input: { subagent_type: "coder", description: "Build the form" } }] }], true);
    for (const status of ["running", "completed"]) {
      view = { ...view, workerViews: [worker(status)] };
      expect(both(view, true)).toContain("Build the form");
      play([{ type: "worker", parentToolUseId: "call-agent", kind: "message", toolUses: [{ id: "w1", name: "Read" }] }], true);
    }
    play([{ type: "tool_result", toolUseId: "call-agent", isError: false, preview: "Done" }, { type: "message", msgId: "n6", text: "It is built.", toolUses: [] }, { type: "notice", text: "[Request interrupted by user]" }, { type: "denied", tool: "Bash" }], true);
    play([{ type: "turn_end", userMessageUuid: "u6", isError: false, costUsd: 9, durationMs: 9_000, models: null, cut: { by: "owner" } }], false);
    const entry = { id: "u6", kind: "turn", managerId: "m", turnId: "u6", at: "2026-12-05T10:01:00.000Z", state: "done", files: [{ path: "src/form.tsx", status: "added", added: 3, removed: 0 }], added: 3, removed: 0 } as never;
    const states: (() => Extra)[] = [
      () => ({ crew: crew({ mood: "stopped" }) }), () => ({ crew: crew({ mood: "failed", hidePaths: true }) }), () => ({ crew: crew({ entries: [entry], model: "claude-opus-5-6" }) }),
      () => ({ crew: crew({ spend: { coder: { usd: 0.4 } } }) }), () => ({ crew: crew({ known: (p) => p === "src/part.ts" }) }), () => ({ newAt: "n6" }), () => ({ newAt: "e1" }),
      () => ({ fates: [{ uuid: "u6", state: "done", at: Date.now(), tasks: [] }] as never }), () => ({ footer: (uuid) => <i>changes of {uuid}</i> }), () => ({ onRetry: undefined }), () => ({ crew: crew({ roster: ["coder", "tester"] }) }),
      () => ({ crew: crew({ speaker: { role: "manager", nickname: "Ivy", title: "Manager", team: "Web", manager: true } }) }),
    ];
    const seen = states.map((extra) => both(view, false, extra));
    expect(new Set(seen).size).toBeGreaterThan(8); // the states really look different, so the comparison says something
    for (const extra of states) both(view, true, extra);
    expect(both(view, false)).toBe(both(view, false));
  });

  test("a kept row is drawn again when an approval in it is answered: its risk line follows", () => {
    const show = place();
    const input = { command: "rm -rf build" };
    const view = [
      { type: "user", uuid: "u1", text: "Clean up" }, { type: "message", msgId: "m1", text: "", toolUses: [{ id: "c1", name: "Bash", input }] },
      { type: "tool_result", toolUseId: "c1", isError: false, preview: "" }, { type: "message", msgId: "n1", text: "Done.", toolUses: [] },
    ].reduce(step, emptyView());
    const at = new Date().toISOString();
    // Without a Retry, which is new on every render: only the approval changes.
    const drawn = (status: string) => show(thread(view, false, { onRetry: undefined, answered: [{ id: "a1", managerId: "m", tool: "Bash", input, status, createdAt: at, answeredAt: at, by: "owner" }] as unknown as Extra["answered"] }));
    // Denied, yet it ran: he did not say yes to it, so it is news. Allowed by himself: it is not.
    expect(drawn("allowed")).not.toContain("Deleted");
    expect(drawn("denied")).toContain("Deleted 1 folder");
    expect(drawn("allowed")).not.toContain("Deleted");
  });

  test("Ask a bot reaches the newest handler from a row that was kept", () => {
    const show = place();
    const view = exchange(1).reduce(step, emptyView());
    const reached: string[] = [];
    show(thread(view, true, { crew: crew({ onAsk: () => reached.push("old") }) }));
    show(thread(view, false, { crew: crew({ onAsk: () => reached.push("old") }) }));
    show(thread(view, false, { crew: crew({ onAsk: () => reached.push("new") }) }));
    press(show.box, "Codycoder");
    expect(reached).toEqual(["new"]);
  });
});

test("`alike`: the same things in a new list, map or object; a function or another class only by itself", () => {
  const f = () => {};
  expect(alike([1, { a: [f] }], [1, { a: [f] }])).toBe(true);
  expect(alike(new Map([["a", { n: 1 }]]), new Map([["a", { n: 1 }]]))).toBe(true);
  expect(alike([1, 2], [1])).toBe(false);
  expect(alike({ a: undefined }, { b: undefined })).toBe(false);
  expect(alike([], {})).toBe(false);
  expect(alike(() => {}, () => {})).toBe(false);
  expect(alike(new Date(1), new Date(1))).toBe(false);
  expect(alike([[[[[1]]]]], [[[[[1]]]]])).toBe(false); // too deep to look: counts as changed, never as the same
});

describe("his message with a request card", () => {
  afterEach(resetStore);
  const card = (id: number, anchor: string, title: string) => ({
    anchor, runs: [], running: 0,
    row: { key: `T:${id}`, id, title, label: null, state: "working", unverified: false, askedAt: 1, updatedAt: 1, closedAt: null, done: 0, total: 0, waiting: 0, last: { at: 1, kind: "x", more: { deep: [1] } } },
  }) as unknown as RequestCard;
  const view = [exchange(1), exchange(2)].flat().reduce(step, emptyView());
  const boardOf = (...cards: RequestCard[]) => ({ managerId: "m", cards: structuredClone(cards) }) as unknown as Board;
  function Cards({ board, onGo }: { board: Board; onGo?: (go: (c: RequestCard) => void) => void }) {
    const requests = useRequestCards("m", { board, error: null }, { project: "/p", hidePaths: false, readOnly: false });
    onGo?.(requests.go);
    return <>{thread(view, false, { cards: requests.cards, onGo: requests.go })}{requests.sheet}</>;
  }
  const one = card(1, "u1", "One");
  const two = card(2, "u2", "Two");

  test("a board read that changes nothing draws no card again; a changed card draws only its own", () => {
    const show = place();
    const drawn = spyOn(cardModule, "RequestCardView").mockImplementation(({ card }) => <p>{card.row.title}</p>);
    try {
      show(<Cards board={boardOf(one, two)} />);
      drawn.mockClear();
      for (let i = 0; i < 3; i++) show(<Cards board={boardOf(one, two)} />);
      expect(drawn).not.toHaveBeenCalled();
      show(<Cards board={boardOf(one, card(2, "u2", "Two, renamed"))} />);
      expect([...new Set(drawn.mock.calls.map(([p]) => p.card.row.title))]).toEqual(["Two, renamed"]);
    } finally { drawn.mockRestore(); }
  });

  test("the card's link lights the request on the page, and opens its window when the page shows none", async () => {
    let go = (_: RequestCard) => {};
    const ringed: string[] = [];
    const line = {
      dataset: {}, parentElement: null, tabIndex: 0, closest: () => null, getClientRects: () => [{}], dispatchEvent: () => true,
      hasAttribute: () => true, focus: () => {}, scrollIntoView: () => {}, classList: { add: (c: string) => void ringed.push(c), remove: () => {} },
    };
    const all = spyOn(document, "querySelectorAll").mockImplementation(((s: string) => (s === '[data-row="T:1"]' ? [line] : [])) as never);
    const first = spyOn(document, "querySelector").mockImplementation(((s: string) => (s === '[data-spot="request:T:1"]' ? line : null)) as never);
    // The window itself, not a stand-in: another file may have loaded it already, and a spy would then never be reached.
    const unstub = stubDialog();
    const show = place();
    const opened = () => { let node: { nodeName: string; textContent: string; childNodes: unknown[] } | undefined; const walk = (n: any): void => { if (n.nodeName === "DIALOG" && n.open) node = n; n.childNodes.forEach(walk); }; walk(show.box); return node?.textContent; };
    try {
      show(<Cards board={boardOf(one)} onGo={(g) => { go = g; }} />);
      go(one);
      await Bun.sleep(10);
      expect(ringed.length).toBe(1);
      expect(opened()).toBeUndefined();
      all.mockImplementation((() => []) as never);
      flushSync(() => go(one));
      await Bun.sleep(30);
      flushSync(() => {});
      expect(opened()).toContain("One");
    } finally { all.mockRestore(); first.mockRestore(); unstub(); }
  });
});

describe("pieces of a streamed answer", () => {
  function clock() {
    const waits = new Map<number, () => void>();
    let n = 0;
    const add = (fn: () => void) => { waits.set(++n, fn); return n; };
    const c: FrameClock = { frame: add, cancelFrame: (id) => void waits.delete(id), timer: add, clearTimer: (id) => void waits.delete(id as number) };
    return { c, waits, first: () => [...waits.values()][0]!(), last: () => [...waits.values()].at(-1)!() };
  }
  test("all pieces of one frame are handed over once, in order; the other clock is stopped", () => {
    const got: string[][] = [];
    const t = clock();
    const b = createBatch<string>((l) => got.push([...l]), t.c);
    for (const x of ["a", "b", "c"]) b.hold(x);
    expect(got).toEqual([]);
    t.first();
    expect(got).toEqual([["a", "b", "c"]]);
    expect(t.waits.size).toBe(0);
    b.hold("d");
    t.last(); // a hidden tab draws no frame: the timer hands over
    expect(got).toEqual([["a", "b", "c"], ["d"]]);
    expect(t.waits.size).toBe(0);
  });
  test("anything else goes at once, after what was held", () => {
    const got: string[][] = [];
    const t = clock();
    const b = createBatch<string>((l) => got.push([...l]), t.c);
    b.hold("a");
    b.flush("end");
    b.flush();
    expect(got).toEqual([["a", "end"]]);
    expect(t.waits.size).toBe(0);
  });
});

describe("an idle page", () => {
  test("asks for the list of chats once for everybody, and seldom for the shells of a chat at rest", async () => {
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    const answer = (path: string): object | null => (path === "/api/managers" ? { managers: [], others: [] } : path.endsWith("/shells") ? [] : path === "/api/session" ? { token: "test-only" } : null);
    const realSocket = globalThis.WebSocket;
    globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket; // never opens
    globalThis.fetch = (async (url: string | URL | Request) => {
      const path = new URL(String(url), "http://localhost").pathname;
      asked.push(path);
      const body = answer(path);
      return body ? Response.json(body) : new Promise<Response>(() => {}); // nothing else matters here
    }) as typeof fetch;
    jest.useFakeTimers();
    const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    try {
      let socket!: ReturnType<typeof useManagersSocket>;
      const Shell = () => { useManagerRows(); return null; };
      const Sidebar = () => { useRecents("root"); return null; };
      const Chat = () => { useShells("m1", true); socket = useManagersSocket(); return null; };
      const show = place();
      show(<><Shell /><Chat /></>);
      await settle();
      jest.advanceTimersByTime(3_000); // the sidebar comes later than the shell
      show(<><Shell /><Chat /><Sidebar /></>);
      await settle();
      asked.length = 0;
      for (let s = 0; s < 60; s++) { jest.advanceTimersByTime(1_000); await settle(); }
      const count = (path: string) => asked.filter((p) => p === path).length;
      expect(count("/api/managers")).toBeGreaterThanOrEqual(5);
      expect(count("/api/managers")).toBeLessThanOrEqual(7); // one poll of 10 s, not two
      expect(count("/api/managers/m1/shells")).toBeGreaterThanOrEqual(1);
      expect(count("/api/managers/m1/shells")).toBeLessThanOrEqual(2); // every 5 s before
      // The chat works again: read at once, then every 5 s. An event of another chat says nothing about this one.
      const arrives = (managerId: string) => { for (const fn of (socket as unknown as { listeners: Map<string, Set<(f: object) => void>> }).listeners.get("ev") ?? []) fn({ managerId, ev: {} }); };
      asked.length = 0;
      arrives("m2");
      await settle();
      expect(count("/api/managers/m1/shells")).toBe(0);
      arrives("m1");
      await settle();
      expect(count("/api/managers/m1/shells")).toBe(1);
      for (let s = 0; s < 11; s++) { jest.advanceTimersByTime(1_000); await settle(); }
      expect(count("/api/managers/m1/shells")).toBe(3);
    } finally {
      jest.useRealTimers();
      globalThis.fetch = realFetch;
      globalThis.WebSocket = realSocket;
      resetSession();
    }
  });

  test("the shells are read often again as soon as the chat works or one runs", () => {
    expect(shellListDelay(false, [])).toBe(30_000);
    expect(shellListDelay(false, [{ endedAt: 1 }])).toBe(30_000);
    expect(shellListDelay(true, [])).toBe(5_000);
    expect(shellListDelay(false, [{}])).toBe(5_000);
  });
});
