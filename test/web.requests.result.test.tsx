import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import type { Notice } from "../src/web/components/requests.actions.tsx";
import { RequestTitle } from "../src/web/components/requests.title.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, requestsState, resetRequests, takePage, useRequestsState } from "../src/web/lib/requests.store.ts";
import { resultText } from "../src/web/lib/requests.words.ts";
import { orderJourneys } from "../src/web/lib/workspace.journey.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.now();
const today = dayOf(NOW);
const OLD = "Add a login page";
const NEW = "Add a sign-in page for guests";
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: OLD, label: null, state: "done", status: "done",
  askedAt: NOW, updatedAt: NOW, closedAt: NOW, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const load = (r: RequestRow) => takePage("/p", { days: [{ day: today, rows: [r], talks: [] }], next: null }, today);
const shown = () => requestsState("/p").days[0]!.rows[0]!;
afterEach(() => { resetRequests(); resetSession(); setCurrentLang("en"); });

describe("what a closed request came to", () => {
  const codes = ["merged", "checked", "answered", "finished", "dropped", "closed_by_you", "dropped_by_you"];
  test("codes read as plain words in both languages, a sentence stays as sent", () => {
    setCurrentLang("id");
    expect(codes.map((c) => resultText(row(), c))).toEqual(["Sudah masuk ke aplikasi", "Selesai, sudah diperiksa", "Pertanyaan Anda sudah dijawab", "Selesai, tanpa catatan hasil", "Dihentikan", "Anda menutupnya", "Anda menghentikannya"]);
    setCurrentLang("en");
    for (const c of codes) expect(resultText(row(), c)).not.toBe(c);
    expect(resultText(row(), "The form now saves.")).toBe("The form now saves.");
    expect(resultText(row(), null)).toBeNull();
  });
  test("nothing when the state chip already says it", () => {
    expect(resultText(row({ state: "cancelled" }), "dropped")).toBeNull();
    expect(resultText(row({ checked: true }), "checked")).toBeNull();
    expect(resultText(row(), "checked")).toBe("Done and checked");
  });
  test("the row shows one truncated line", () => {
    load(row({ result: "merged" }));
    setCurrentLang("id");
    const html = renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: true, onAsk: () => {} }));
    expect(html).toMatch(/<span class="line-clamp-1[^"]*">Hasil: Sudah masuk ke aplikasi<\/span>/);
  });
});

test("requests on hold come after all others", () => {
  const journey = (requestId: number, over: Partial<Journey> = {}): Journey => ({
    requestId, title: "t", asked: "", askedAt: NOW, state: "next", steps: [], done: 0, total: 0, eta: null, waiting: [], events: [], updatedAt: NOW - requestId, ...over,
  });
  const order = orderJourneys([journey(1, { held: { until: null } }), journey(2), journey(3, { state: "waiting" }), journey(4, { held: { until: NOW }, waiting: ["a key"] })]);
  expect(order.map((j) => j.requestId)).toEqual([3, 2, 1, 4]);
});

type Node = { childNodes: Node[]; nodeName: string; focus?: () => void };
type Props = Record<string, any>;
const propsOf = (n: Node): Props | undefined => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Props | undefined;
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];

describe("renaming", () => {
  const realFetch = globalThis.fetch;
  let restore = () => {};
  let proto: Node;
  let box: HTMLElement;
  let root: Root;
  let focused: Node | undefined;
  let sent: { path: string; body: unknown }[];
  let notices: Notice[];
  let refuse: string | null;
  beforeAll(() => {
    restore = installTinyDom();
    proto = Object.getPrototypeOf(tinyBox()) as Node;
    proto.focus = function (this: Node) { focused = this; };
  });
  afterAll(async () => {
    await Bun.sleep(20);
    delete proto.focus;
    restore();
  });
  function Card() {
    const s = useRequestsState("/p");
    return createElement(RequestTitle, { project: "/p", row: s.days[0]!.rows[0]!, hidePaths: false, tell: (n: Notice) => notices.push(n) });
  }
  beforeEach(() => {
    sent = [];
    notices = [];
    refuse = null;
    focused = undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      if (init?.method !== "POST") return Response.json({ days: [{ day: today, rows: [shown()], talks: [] }], next: null });
      const body = JSON.parse(String(init.body)) as { title: string; label: string };
      sent.push({ path: url, body });
      if (refuse) return Response.json({ error: refuse }, { status: 400 });
      return Response.json({ task: { id: 1, title: body.title, label: body.label } });
    }) as unknown as typeof fetch;
    load(row());
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root.render(createElement(Card)));
  });
  afterEach(() => { flushSync(() => root.unmount()); globalThis.fetch = realFetch; });

  const find = (match: (p: Props, n: Node) => boolean) => all(box as unknown as Node).find((n) => { const p = propsOf(n); return p !== undefined && match(p, n); });
  const pencil = () => find((p) => p["aria-label"] === "Rename" || p["aria-label"] === "Ganti judul");
  const input = () => find((_, n) => n.nodeName === "INPUT");
  const open = () => flushSync(() => propsOf(pencil()!)!.onClick());
  const type = (value: string) => flushSync(() => propsOf(input()!)!.onChange({ target: { value } }));
  const submit = async () => {
    flushSync(() => propsOf(find((_, n) => n.nodeName === "FORM")!)!.onSubmit({ preventDefault() {} }));
    await Bun.sleep(10);
  };

  test("saves, shows the new title at once, returns the focus, and Undo puts the old one back", async () => {
    open();
    const label = find((_, n) => n.nodeName === "LABEL")!;
    expect(propsOf(label)!.htmlFor).toBe(propsOf(input()!)!.id);
    type(NEW);
    flushSync(() => propsOf(find((_, n) => n.nodeName === "FORM")!)!.onSubmit({ preventDefault() {} }));
    expect(shown().title).toBe(NEW);
    await Bun.sleep(10);
    expect(sent).toEqual([{ path: "/api/tasks/1/rename", body: { title: NEW, label: NEW } }]);
    expect(input()).toBeUndefined();
    expect(focused).toBe(pencil()!);
    expect(notices[0]!.text).toBe("Renamed.");
    notices[0]!.undo!();
    await Bun.sleep(10);
    expect(sent[1]!.body).toEqual({ title: OLD, label: OLD });
    expect(shown().title).toBe(OLD);
  });
  test("a refused title says why in the page's language and keeps what was typed", async () => {
    setCurrentLang("id");
    refuse = "title must have at least 3 words";
    open();
    type("Perbaikilah");
    await submit();
    expect(markupOf(box)).toContain("Pakai paling sedikit 3 kata.");
    expect(propsOf(input()!)!.value).toBe("Perbaikilah");
    expect(shown().title).toBe(OLD);
    expect(notices).toEqual([]);
  });
  test("Escape cancels without sending and returns the focus", () => {
    open();
    type(NEW);
    flushSync(() => propsOf(input()!)!.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }));
    expect(input()).toBeUndefined();
    expect(focused).toBe(pencil()!);
    expect(sent).toEqual([]);
    expect(shown().title).toBe(OLD);
  });
});
