// T-1847: the name over a part of a report opens that request's window over the chat.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Topic } from "../src/board/board.types.ts";
import type { RequestCard } from "../src/board/request.card.types.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { VoicedText } from "../src/web/components/answer.parts.tsx";
import { NoticeCard } from "../src/web/components/chat.notice.tsx";
import { withoutName } from "../src/web/lib/answer.topic.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useKeptRows } from "../src/web/lib/draw.kept.ts";
import { useRequestCards } from "../src/web/lib/request.cards.use.ts";
import { RequestOpenContext } from "../src/web/lib/request.open.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.now();
const topics: Topic[] = [
  { id: 1, name: "Login page", hue: 0, steps: [11], runs: [] },
  { id: 2, name: "Sleep report", hue: 1, steps: [], runs: [] },
];
const row = (n: number, over: Partial<RequestRow> = {}): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `full title ${n}`, label: null, state: "done", status: "done",
  askedAt: NOW, updatedAt: NOW, closedAt: NOW, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});

const realFetch = globalThis.fetch;
let restore = () => {};
let unstub = () => {};
let root: Root | null = null;
let box: HTMLElement;
/** What `tasks.request` answers, by id: a status, or the body. */
let detail: (id: number) => Response;
let drawn = 0;
beforeAll(async () => { restore = installTinyDom(); unstub = stubDialog(); await import("../src/web/components/requests.window.tsx"); });
afterAll(async () => { await Bun.sleep(20); unstub(); restore(); });
beforeEach(() => {
  detail = (id) => Response.json({ messages: [], journey: { steps: [], events: [], waiting: [] }, row: row(id) });
  globalThis.fetch = (async (url: string) => {
    if (url.startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
    const id = /\/api\/tasks\/requests\/(\d+)/.exec(url)?.[1];
    return id ? detail(Number(id)) : Response.json({ days: [], next: null });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetStore(); resetSession(); globalThis.fetch = realFetch;
});

const settle = async () => { await Bun.sleep(30); flushSync(() => {}); };
type Node = { nodeName: string; textContent: string; childNodes: Node[]; getAttribute(name: string): string | null };
const all = (n: Node, name: string): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(c, name))];
const find = (name: string) => all(box as unknown as Node, name);
const inWindow = () => find("DIALOG")[0]!.textContent;
const marker = (name: string) => find("BUTTON").find((b) => b.getAttribute("aria-label") === `Open details: ${name}`)!;
let focused: string[] = [];
/** A click as the browser gives it: the button is the event's target. */
const click = (name: string) => {
  const node = marker(name);
  const props = Object.entries(node).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
  flushSync(() => props.onClick({ currentTarget: { focus: () => void focused.push(name), isConnected: true } }));
};

const report = <VoicedText voice="report" text="x" parts={[{ kind: "request", topic: topics[0]!, text: "Form done." }, { kind: "request", topic: topics[1]!, text: "Report done." }, { kind: "request", topic: topics[0]!, text: "More." }]} />;

function Kept() {
  const keep = useKeptRows();
  return <>{keep("r", [], () => { drawn++; return report; })}</>;
}

function Chat({ cards }: { cards: RequestCard[] }) {
  const requests = useRequestCards("chat-1", { board: { cards } as never, error: null }, { project: "/p", hidePaths: false, readOnly: true });
  return (
    <RequestOpenContext.Provider value={requests.open}>
      <Kept />
      {requests.sheet}
    </RequestOpenContext.Provider>
  );
}

async function show(cards: RequestCard[] = []): Promise<void> {
  drawn = 0;
  focused = [];
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<Chat cards={cards} />));
  await settle();
}

describe("the marker", () => {
  test("outside the chat it stays plain text", () => {
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(report));
    expect(find("BUTTON")).toEqual([]);
    expect(box.textContent).toContain("Login page");
  });

  test("in an app notice the request chip is a button too", () => {
    box = tinyBox();
    root = createRoot(box);
    const asked: number[] = [];
    flushSync(() => root!.render(
      <RequestOpenContext.Provider value={(r) => void asked.push(r.id)}>
        <NoticeCard text="[claude-manager] Owner put off T-11 (now todo)." at={null} ctx={{ topics }} />
      </RequestOpenContext.Provider>,
    ));
    click("Login page");
    expect(asked).toEqual([1]);
  });
});

describe("the window", () => {
  test("a click opens that request, walks the report in order, and the kept row is not drawn again", async () => {
    await show([{ row: row(2, { title: "card title two" }) } as RequestCard]);
    click("Sleep report");
    await settle();
    expect(inWindow()).toContain("card title two");
    expect(inWindow()).toContain("2 of 2");
    flushSync(() => press(box, "Previous"));
    await settle();
    expect(inWindow()).toContain("full title 1");
    expect(inWindow()).toContain("1 of 2");
    expect(drawn).toBe(1);
  });

  test("the name he clicked stands over the long title, and not twice when it is the title", async () => {
    await show();
    click("Login page");
    await settle();
    expect(inWindow()).toMatch(/^About: Login pagefull title 1/);
    flushSync(() => press(box, "Close"));
    detail = (id) => Response.json({ messages: [], journey: { steps: [], events: [], waiting: [] }, row: row(id, { title: "Sleep report" }) });
    click("Sleep report");
    await settle();
    expect(inWindow()).toMatch(/^Sleep report(?!.*Sleep report)/);
  });

  test("closing gives the focus back to the button that was pressed", async () => {
    await show();
    click("Login page");
    await settle();
    expect(inWindow()).toContain("full title 1");
    focused = [];
    flushSync(() => press(box, "Close"));
    await settle();
    expect(focused).toEqual(["Login page"]);
  });

  test("a failed read says so and Try again reads it", async () => {
    detail = () => Response.json({ error: "boom" }, { status: 500 });
    await show();
    click("Login page");
    await settle();
    expect(inWindow()).toContain("Login page");
    expect(inWindow()).toContain("Couldn't load the details.");
    detail = (id) => Response.json({ messages: [], journey: { steps: [], events: [], waiting: [] }, row: row(id) });
    flushSync(() => press(box, "Try again"));
    await settle();
    expect(inWindow()).toContain("full title 1");
  });

  test("an older host without the row says it cannot be shown, with the way to the requests page", async () => {
    detail = () => Response.json({ messages: [], journey: { steps: [], events: [], waiting: [] } });
    await show();
    click("Login page");
    await settle();
    expect(inWindow()).toContain("This request cannot be shown here yet.");
    expect(find("A").map((a) => a.getAttribute("href"))).toContain("#/requests");
  });
});

describe("a heading that only repeats the name", () => {
  const cases: [heading: string, name: string, drops: boolean][] = [
    ["## People card, clear and honest", "Clear People card", true],
    ["# Login page", "login page", true],
    ["### [T-12] The login page!", "Login page", true],
    ["## Kartu Orang yang jelas", "Kartu Orang jelas", true],
    ["## Laporan tidur untuk pemilik", "Laporan tidur", true],
    ["## Sleep report now sends at night", "Night sleep report", true],
    ["## What changed", "Login page", false],
    ["## Cara mencobanya", "Halaman masuk", false],
    ["## Login tests", "Login page", false],
    ["## Halaman masuk gagal dibuka", "Tombol keluar halaman", false],
    ["## ...", "Login page", false],
    ["Login page", "Login page", false],
  ];
  test.each(cases)("%p under %p: dropped %p", (heading, name, drops) => {
    expect(withoutName(`${heading}\nThe body.\n## Login page`, name)).toBe(drops ? "The body.\n## Login page" : `${heading}\nThe body.\n## Login page`);
  });
});
