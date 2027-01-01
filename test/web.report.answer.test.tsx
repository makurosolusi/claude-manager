// T-1757: a result is answered under its block in the report, with the row's own buttons and Undo.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Topic } from "../src/board/board.types.ts";
import type { RequestCard } from "../src/board/request.card.types.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { VoicedText } from "../src/web/components/answer.parts.tsx";
import type { About, TopicPart } from "../src/web/lib/answer.topic.ts";
import type { Voice } from "../src/web/lib/answer.voice.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { newestReports,RequestStateContext, type RequestStates, type Said } from "../src/web/lib/request.state.ts";
import { requestsState, resetRequests } from "../src/web/lib/requests.store.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const topic: Topic = { id: 1, name: "Login page", hue: 0, steps: [], runs: [] };
const parts: TopicPart[] = [{ kind: "request", topic, text: "Form done." }];
const row = (status: RequestRow["status"], updatedAt = 1): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "request number one", label: null, state: status === "review" ? "checking" : status === "done" ? "done" : "next",
  status, askedAt: 0, updatedAt, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
  // The buttons under a report are his turn only: a result in review whose manager is gone.
  ...(status === "review" && { yourCheck: true as const }),
});
const card = (r: RequestRow) => ({ row: r, runs: [], running: 0 }) as unknown as RequestCard;

const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | null = null;
let box: HTMLElement;
let server: RequestRow;
let sent: { act: string }[] = [];
let fail = false;
let hold: Promise<void> | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});

interface Shown { cards?: RequestCard[]; unreadSince?: number; readOnly?: boolean; newest?: number[]; block?: number }

function Page({ cards = [card(row("review"))], unreadSince, readOnly, newest = [1], block = 0 }: Shown) {
  const [said, setSaid] = useState<ReadonlyMap<number, Said>>(() => new Map());
  const say = useCallback((id: number, next: (before: Said | undefined) => Said) => setSaid((all) => new Map(all).set(id, next(all.get(id)))), []);
  const states: RequestStates = { cards, unreadSince, project: readOnly ? undefined : "/p", said, say };
  return (
    <RequestStateContext.Provider value={states}>
      {/* A new key draws the report anew, as a redrawn row does. */}
      <VoicedText key={block} voice="report" text="x" parts={parts} newest={newest} />
    </RequestStateContext.Provider>
  );
}

const settle = async () => { await Bun.sleep(30); flushSync(() => {}); };
async function show(props: Shown = {}) {
  if (!root) {
    server = row("review");
    sent = [];
    fail = false;
    hold = null;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
      if (url.endsWith("/decide")) {
        const body = JSON.parse(String(init!.body)) as { act: string };
        sent.push(body);
        await hold;
        if (fail) return Response.json({ error: "no" }, { status: 500 });
        server = body.act === "undo" ? row("review", 3) : row(body.act === "accept" ? "done" : "todo", 2);
        return Response.json({ task: { id: 1, status: server.status }, decision: null, finishing: 0 });
      }
      if (/\/requests\/1$/.test(url)) return Response.json({ row: server, messages: [], journey: { steps: [], events: [], waiting: [] } });
      return Response.json({ days: [], next: null });
    }) as unknown as typeof fetch;
    box = tinyBox();
    root = createRoot(box);
  }
  flushSync(() => root!.render(<Page {...props} />));
  await settle();
}

type Node = { nodeName: string; textContent: string; childNodes: Node[] };
const all = (n: Node, name: string): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(c, name))];
const find = (name: string) => all(box as unknown as Node, name);
const props = <T,>(n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as T;
const button = (text: string) => find("BUTTON").find((b) => b.textContent === text);
const click = async (text: string) => {
  flushSync(() => props<{ onClick: (e: object) => void }>(button(text)!).onClick({ detail: 1, currentTarget: {} }));
  await settle();
};
const disabled = () => props<{ disabled: boolean }>(find("FIELDSET")[0]!).disabled;
const type = (value: string) => flushSync(() => props<{ onChange: (e: object) => void }>(find("TEXTAREA")[0]!).onChange({ target: { value } }));

describe("when the foot is there", () => {
  test("a result in review on the newest report gets the row's buttons", async () => {
    await show();
    expect(button("Done")).toBeDefined();
    expect(button("Not right yet")).toBeDefined();
  });

  test("Not right yet is in sight at every width, and not a second time under the ⋯", async () => {
    await show();
    const found = find("BUTTON").filter((b) => b.textContent === "Not right yet");
    expect(found).toHaveLength(1);
    const { role, className } = props<{ role?: string; className: string }>(found[0]!);
    expect(role).toBeUndefined();
    expect(className.split(" ")).not.toContain("hidden");
  });

  test.each([
    ["closed",{ cards: [card(row("done"))] }],
    ["working", { cards: [card(row("in_progress"))] }],
    ["without a live card", { cards: [] }],
    ["read only", { readOnly: true }],
    ["on an older report", { newest: [] }],
  ])("none when %s", async (_, shown: Shown) => {
    await show(shown);
    expect(find("FIELDSET")).toHaveLength(0);
    expect(find("BUTTON").map((b) => b.textContent)).not.toContain("Done");
  });

  test("disabled while the cards are out of date", async () => {
    await show({ unreadSince: Date.now() });
    expect(disabled()).toBe(true);
  });
});

describe("a result a turn runs on again", () => {
  const working = card({ ...row("review"), state: "working" });
  const strip = () => find("DIV").filter((d) => props<{ className?: string }>(d).className?.includes("@container"));

  test("has no strip at all", async () => {
    await show({ cards: [working] });
    expect(strip()).toHaveLength(0);
    expect(find("BUTTON")).toHaveLength(0);
  });

  test("keeps the notice, without buttons", async () => {
    await show();
    await click("Done");
    await click("Undo");
    await show({ cards: [working] });
    expect(box.textContent).toContain("Undone.");
    expect(button("Done")).toBeUndefined();
    expect(find("BUTTON")).toHaveLength(0);
  });

  test.each([["working", working], ["no longer in review", card(row("in_progress", 5))]])("keeps the form he is typing in when it turns %s", async (_, next) => {
    await show();
    await click("Not right yet");
    type("half a sentence");
    await show({ cards: [next] });
    expect(props<{ value: string }>(find("TEXTAREA")[0]!).value).toBe("half a sentence");
  });
});

describe("a decision", () => {
  test("is said in place with Undo, the badge follows, and the line stands without its card or its old row", async () => {
    await show();
    await click("Done");
    expect(sent.map((s) => s.act)).toEqual(["accept"]);
    expect(box.textContent).toContain("Closed as done.");
    expect(box.textContent).toContain("Undo");
    expect(button("Not right yet")).toBeUndefined();
    expect(find("H3")[0]!.textContent).toBe("About: Login page");
    expect(box.textContent).not.toContain("Needs checking"); // the card still reads review
    await show({ cards: [], block: 1 });
    expect(box.textContent).toContain("Closed as done.");
    await click("Undo");
    expect(sent.map((s) => s.act)).toEqual(["accept", "undo"]);
    expect(box.textContent).toContain("Undone.");
    expect(button("Done")).toBeDefined();
  });

  test("takes no second click while it is on its way", async () => {
    await show();
    let release = () => {};
    hold = new Promise((r) => { release = r; });
    await click("Done");
    expect(disabled()).toBe(true);
    release();
    await settle();
    expect(requestsState("/p").acting).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  test("that fails is said in the usual words and the buttons come back", async () => {
    await show();
    fail = true;
    await click("Done");
    expect(box.textContent).toContain("That didn't work, so nothing changed. Try again.");
    expect(button("Done")).toBeDefined();
    expect(disabled()).toBe(false);
  });

  test("goes with a result that comes back for review", async () => {
    await show();
    await click("Done");
    await show({ cards: [card(row("review", 9))] });
    expect(box.textContent).not.toContain("Closed as done.");
    expect(button("Done")).toBeDefined();
  });
});

describe("Not right yet", () => {
  test("asks under the text, Esc keeps the draft, sending opens the request again", async () => {
    await show();
    await click("Not right yet");
    type("the footer is missing");
    const esc = find("DIV").find((d) => props<{ onKeyDown?: unknown }>(d).onKeyDown)!;
    flushSync(() => props<{ onKeyDown: (e: object) => void }>(esc).onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }));
    expect(find("TEXTAREA")).toHaveLength(0);
    await click("Not right yet");
    expect(props<{ value: string }>(find("TEXTAREA")[0]!).value).toBe("the footer is missing");
    flushSync(() => press(box, "Back"));
    expect(requestsState("/p").drafts).toEqual({ "T:1": "the footer is missing" });
    await click("Not right yet");
    flushSync(() => props<{ onSubmit: (e: object) => void }>(find("FORM")[0]!).onSubmit({ preventDefault() {}, currentTarget: {} }));
    await settle();
    expect(sent).toEqual([{ act: "reopen", from: "review", why: "the footer is missing" } as { act: string }]);
    expect(box.textContent).toContain("Opened again.");
    expect(find("TEXTAREA")).toHaveLength(0);
  });
});

test("the newest report of a request is the last message whose report has it", () => {
  const about = new Map<string, About>(["a", "b", "c"].map((id) => [id, { texts: [parts], calls: new Map(), ids: new Set([1]), key: id }]));
  const voices = new Map<string, Voice[]>([["a", ["report"]], ["b", ["report"]], ["c", ["note"]]]);
  expect(newestReports(about, voices)).toEqual(new Map([["b", [1]]]));
});
