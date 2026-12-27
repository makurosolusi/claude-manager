import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem } from "../src/needs/needs.types.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { runNeedAct, type NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { runStep, type Notice } from "../src/web/components/requests.actions.tsx";
import { SendBackForm } from "../src/web/components/tasks.sendback.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { forgetStepLists } from "../src/web/lib/requests.act.ts";
import { needRow } from "../src/web/lib/overview.suggest.ts";
import { dayOf, requestsState, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";

// "It's done" and "Not yet" on whatever asks him to try or check something (T-1824).

// test-only fixtures
const NOW = Date.now();
const parked = (over: Partial<NeedItem> = {}): NeedItem => ({
  key: "task:76", keys: ["task:76"], kind: "question", at: NOW, managerId: "m1", taskId: 76, title: "Play a video loud", tone: "warning", canSnooze: true, status: "todo", ...over,
});
const rowOf = (item: NeedItem) => needRow(item, { chats: [], approvals: [], requests: [], taskHref: () => "#/t" });
const actions: NeedsActions = { busy: new Set(), act: () => {}, answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };
const html = (item: NeedItem, readOnly = false) => renderToStaticMarkup(createElement(NeedRowView, { row: rowOf(item), now: NOW, readOnly, actions, requests: [] }));
const text = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const request = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Video sound", label: null, state: "waiting", status: "in_progress",
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 2, waiting: 1, unverified: false, checked: false, last: null, step: { id: 76, status: "todo" }, ...over,
});
const today = dayOf(NOW);
const load = (r: RequestRow) => takePage("/p", { days: [{ day: today, rows: [r], talks: [] }], next: null }, today);
const shown = () => requestsState("/p").days[0]!.rows[0]!;
const view = () => renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false, onAsk: () => {} }));

let sent: { path: string; body: unknown }[] = [];
let reads = 0;
let reply: (path: string) => Response = () => Response.json({});
const realFetch = globalThis.fetch;
beforeEach(async () => {
  sent = [];
  reads = 0;
  forgetStepLists(); // only what this file shows is read again, not what an earlier test file showed
  setRequestsMode("date");
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Response.json({ write: true, token: "t" });
    if (init?.method !== "POST") {
      if (path !== "/api/tasks/requests") return Response.json({});
      reads++;
      return Response.json({ days: requestsState("/p").days, next: null });
    }
    sent.push({ path, body: JSON.parse(String(init.body)) });
    return reply(path);
  }) as unknown as typeof fetch;
  await loadSession();
});
afterEach(() => { globalThis.fetch = realFetch; reply = () => Response.json({}); resetRequests(); resetSession(); setCurrentLang("en"); });
const settle = () => new Promise((r) => setTimeout(r, 10));

const STATUS = "/api/tasks/76/status";
const COMMENT = "/api/tasks/76/comments";

describe("the row in Needs you", () => {
  test("a parked step has It's done as the main button and Not yet, in both languages", () => {
    expect(text(html(parked()))).toContain("It's done Not yet");
    expect(html(parked())).toMatch(/data-variant="default"[^>]*><svg[^>]*lucide-check"[^>]*aria-hidden="true"(?:(?!<\/svg>).)*<\/svg>It&#x27;s done</);
    expect(html(parked())).toMatch(/lucide-undo-2(?:(?!<\/svg>).)*<\/svg>Not yet</);
    expect(html(parked())).not.toContain("recommended");
    setCurrentLang("id");
    expect(text(html(parked()))).toContain("Sudah beres Belum beres");
  });
  test("none when read-only or from a host that sends no status; a task in review keeps Done and Not right yet", () => {
    expect(html(parked(), true)).not.toContain("<button");
    expect(rowOf(parked({ status: undefined }))).toMatchObject({ buttons: [] });
    expect(text(html(parked({ status: undefined })))).not.toMatch(/It's done|Not yet/);
    expect(text(html(parked({ status: "review", review: true })))).toContain("Done Not right yet");
  });
  test("the Not yet box can be sent with no words; Send back still needs them", () => {
    const form = (optional: boolean) => renderToStaticMarkup(createElement(SendBackForm, { note: "", optional, onNote: () => {}, busy: false, onSend: () => {}, onEsc: () => {}, onCancel: () => {} }));
    expect(form(true)).toContain("(optional)");
    expect(form(true)).not.toMatch(/type="submit"[^>]* disabled/);
    expect(form(false)).toMatch(/type="submit"[^>]* disabled=""[^>]*><svg[^>]*lucide-undo-2(?:(?!<\/svg>).)*<\/svg>Not right yet</);
  });
  test("It's done closes the step as listed, and Undo puts it back", async () => {
    const [button] = rowOf(parked()).buttons;
    const done = await runNeedAct(button!.act, parked(), []);
    expect(done.text).toBe("Marked “Play a video loud” done");
    await done.undo!();
    expect(sent).toEqual([{ path: STATUS, body: { status: "done", from: "todo" } }, { path: STATUS, body: { status: "todo", from: "done", undo: true } }]);
  });
  test("Not yet gives the step to the team, with his words only when he wrote some", async () => {
    await runNeedAct({ kind: "notyet", task: 76, from: "todo", note: "" }, parked(), []);
    const said = await runNeedAct({ kind: "notyet", task: 76, from: "todo", note: "still crackles" }, parked(), []);
    await said.undo!();
    expect(sent).toEqual([
      { path: STATUS, body: { status: "in_progress", from: "todo" } },
      { path: STATUS, body: { status: "in_progress", from: "todo" } }, { path: COMMENT, body: { text: "still crackles" } },
      { path: STATUS, body: { status: "todo", from: "in_progress", undo: true } },
    ]);
  });
  test("a step already in progress still moves, so it leaves him", async () => {
    const done = await runNeedAct({ kind: "notyet", task: 76, from: "in_progress", note: "" }, parked(), []);
    await done.undo!();
    expect(sent).toEqual([{ path: STATUS, body: { status: "todo", from: "in_progress" } }, { path: STATUS, body: { status: "in_progress", from: "todo", undo: true } }]);
  });
  test("an act there reads My requests again", async () => {
    load(request());
    view();
    await runNeedAct({ kind: "did", task: 76, from: "todo" }, parked(), []);
    await settle();
    expect(reads).toBe(1);
  });
});

describe("My requests", () => {
  test("a request that waits on a step shows the same two buttons; waiting for another reason keeps Answer", () => {
    load(request());
    expect(view()).toContain('aria-label="It&#x27;s done: Video sound"');
    expect(view()).toContain('aria-label="Not yet: Video sound"');
    expect(view()).toMatch(/aria-label="It&#x27;s done: Video sound"[^>]*><svg[^>]*lucide-check"/);
    expect(view()).toMatch(/aria-label="Not yet: Video sound"[^>]*><svg[^>]*lucide-undo-2/);
    expect(view()).not.toContain('aria-label="Answer: Video sound"');
    load(request({ step: undefined }));
    expect(view()).toMatch(/aria-label="Answer: Video sound"[^>]*>Answer</); // only the two answers wear a picture
    expect(view()).not.toContain("Not yet");
  });

  const act = async (note?: string) => {
    const notices: Notice[] = [];
    await runStep({ project: "/p", row: shown(), tell: (n) => notices.push(n) }, note);
    return notices;
  };

  test("It's done acts on the step, the row stops waiting, and Undo restores it", async () => {
    load(request());
    const [notice] = await act();
    expect(notice).toMatchObject({ tone: "success", text: "Marked done." });
    expect(shown().state).not.toBe("waiting");
    notice!.undo!();
    await settle();
    expect(sent).toEqual([{ path: STATUS, body: { status: "done", from: "todo" } }, { path: STATUS, body: { status: "todo", from: "done", undo: true } }]);
  });
  test("Not yet acts on the step with his words", async () => {
    load(request());
    const [notice] = await act("still crackles");
    expect(notice!.text).toBe("The team has it again.");
    expect(sent).toEqual([{ path: STATUS, body: { status: "in_progress", from: "todo" } }, { path: COMMENT, body: { text: "still crackles" } }]);
  });
  test("moved but the words were lost: he reads that, and can still undo", async () => {
    load(request());
    reply = (p) => (p === COMMENT ? Response.json({ error: "host is down" }, { status: 500 }) : Response.json({}));
    const [notice] = await act("still crackles");
    expect(notice).toMatchObject({ tone: "danger", text: "it is with the team again, but your note was not saved: host is down" });
    expect(notice!.undo).toBeDefined();
  });
  test("refused by the host: the row stands as it was", async () => {
    load(request());
    reply = () => Response.json({ error: "task T-76 is done now, not todo" }, { status: 409 });
    const [notice] = await act();
    expect(notice!.tone).toBe("danger");
    expect(shown().step).toEqual({ id: 76, status: "todo" });
  });
});
