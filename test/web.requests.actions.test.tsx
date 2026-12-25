import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import type { TaskHistory } from "../src/tasks/tasks.types.ts";
import { actionsFor, nextNotice, once,runAct, type Notice } from "../src/web/components/requests.actions.tsx";
import { Decisions } from "../src/web/components/requests.details.tsx";
import { historyText } from "../src/web/components/tasks.drawer.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { setFocusPick } from "../src/web/lib/companion.focus.ts";
import { atNine, atNineOn, decide } from "../src/web/lib/requests.act.ts";
import { dayOf, requestsState, resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

const NOW = Date.now();
const today = dayOf(NOW);
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add login", label: null, state: "working", status: "in_progress",
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const load = (r: RequestRow) => takePage("/p", { days: [{ day: today, rows: [r], talks: [] }], next: null }, today);
const shown = () => requestsState("/p").days[0]!.rows[0]!;
const view = (readOnly = false) => renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly, onAsk: () => {} }));

interface Sent { path: string; body: unknown }
/** A dashboard that records writes and answers `status` to them; reads of the list show what `listed` holds. */
function serve({ status = 200, finishing = 0, listed = null as RequestRow | null } = {}): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    const path = url.split("?")[0]!;
    if (init?.method !== "POST") {
      if (path === "/api/tasks/requests") return Response.json({ days: [{ day: today, rows: [listed ?? shown()], talks: [] }], next: null });
      return Response.json({ task: { id: 1, priority: 2, status: "in_progress", updatedAt: NOW } });
    }
    const body = JSON.parse(String(init.body)) as { act?: string };
    sent.push({ path, body });
    if (status !== 200) return Response.json({ error: "task T-1 is done now, not in_progress" }, { status });
    const to = body.act === "drop" ? "cancelled" : body.act === "undo" ? "in_progress" : "backlog";
    return Response.json({ task: { id: 1, status: to }, decision: null, finishing });
  }) as unknown as typeof fetch;
  return sent;
}

const realFetch = globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
// Pointing at a request reads the page's address.
beforeEach(() => { globalThis.location = { hash: "#/" } as Location; });
// The pick is the app's one: its chip would show in a later test file's message box.
afterEach(() => { setFocusPick(null); resetRequests(); resetSession(); setCurrentLang("en"); globalThis.fetch = realFetch;
  if (realLocation) Object.defineProperty(globalThis, "location", realLocation); else delete (globalThis as { location?: Location }).location;
});

const click = async (act: Parameters<typeof runAct>[1], until?: number, onAsk?: () => void) => {
  const notices: Notice[] = [];
  await runAct({ project: "/p", row: shown(), tell: (n) => notices.push(n), onAsk }, act, until);
  return notices;
};
const settle = () => new Promise((r) => setTimeout(r, 10));

describe("which buttons", () => {
  test("two that fit the state, only what the server takes in the rest", () => {
    expect(actionsFor(row())).toEqual({ main: ["first", "later"], more: ["continue", "later", "keep", "drop"] });
    expect(actionsFor(row({ state: "next", status: "todo" })).main).toEqual(["first", "later"]);
    expect(actionsFor(row({ state: "checking", status: "review" })).main).toEqual(["reopen"]);
    expect(actionsFor(row({ state: "done", status: "done" }))).toEqual({ main: ["reopen"], more: [] });
    expect(actionsFor(row({ state: "later", status: "backlog" })).main).toEqual(["continue"]);
    expect(actionsFor(row({ state: "kept", status: "backlog" }))).toEqual({ main: ["continue"], more: ["first", "later", "drop"] });
    expect(actionsFor(row({ state: "cancelled", status: "cancelled" }))).toEqual({ main: ["continue"], more: [] });
    expect(actionsFor(row({ status: null }))).toEqual({ main: [], more: [] });
  });
  test("a narrow list keeps one line: the second button hides and the menu holds it, also when it is the only extra", () => {
    expect(actionsFor(row({ state: "waiting", status: "review" })).more).toContain("keep");
    expect(actionsFor(row({ state: "waiting", status: "todo" }))).toMatchObject({ main: ["later", "keep"], more: expect.arrayContaining(["keep"]) });
    load(row());
    const html = view();
    const button = (name: string) => new RegExp(`<button[^>]*aria-label="${name}: Add login"[^>]*>|<button[^>]*class="[^"]*"[^>]*aria-label="${name}: Add login"`).exec(html)![0];
    expect(button("Put off")).toContain("@[17rem]:inline-flex");
    expect(button("Do first")).not.toContain("@[17rem]");
    expect(html).not.toContain("flex-wrap items-center justify-end");
    expect(/aria-label="More"[\s\S]*?<\/div>/.exec(html)![0]).toContain("Put off");
  });
  test("a dropped request reads Dropped, apart from Undo", () => {
    load(row({ state: "cancelled", status: "cancelled" }));
    expect(view()).toContain(">Dropped<");
    setCurrentLang("id");
    expect(view()).toContain(">Dihentikan<");
  });
  test("named for the request, beside the row's toggle and never inside it; none when read-only", () => {
    load(row());
    const html = view();
    for (const name of ['aria-label="Do first: Add login"', 'aria-label="Put off: Add login"', 'aria-label="More actions: Add login"', 'aria-label="Ask about Add login"']) expect(html).toContain(name);
    const toggle = /<button type="button" aria-expanded="false" aria-controls="[^"]*" class="[^"]*min-h-11[\s\S]*?<\/button>/.exec(html)![0];
    expect(toggle.match(/<button/g)).toHaveLength(1);
    expect(toggle).not.toContain("Put off");
    expect(view(true)).not.toContain("Put off");
  });
  test("a put-off row says until when and who; Indonesian keeps Drop and Undo apart", () => {
    load(row({ state: "later", status: "backlog", decision: { act: "later", by: "owner", at: NOW, until: new Date(2027, 0, 2, 9).getTime() } }));
    expect(view()).toContain("Put off until 2 Jan");
    expect(view()).toContain("by you");
    setCurrentLang("id");
    const html = view();
    expect(html).toContain("Ditunda sampai 2 Jan");
    expect(html).toContain("oleh Anda");
    expect(html).toContain('aria-label="Lanjutkan: Add login"');
    expect(html).toContain("Hentikan");
  });
});

describe("a decision", () => {
  test("sends the status the row showed, changes the row at once, and Undo puts it back", async () => {
    const sent = serve();
    load(row());
    const until = atNine(1);
    const going = click("later", until);
    expect(shown().state).toBe("later");
    const [notice] = await going;
    expect(sent[0]).toEqual({ path: "/api/tasks/1/decide", body: { act: "later", from: "in_progress", until } });
    expect(notice!.text).toStartWith("Put off until ");
    await settle(); // the list is read again before he can click
    notice!.undo!();
    await settle();
    expect(sent[1]).toEqual({ path: "/api/tasks/1/decide", body: { act: "undo", from: "backlog" } });
    expect(shown().state).toBe("working");
  });
  test("a refusal rolls the row back and shows no server text", async () => {
    serve({ status: 400 });
    load(row());
    const notices = await click("drop");
    expect(shown().state).toBe("working");
    expect(notices).toEqual([{ tone: "danger", text: "That didn't work, so nothing changed. Try again." }]);
  });
  test("409 reads the row again and says it changed", async () => {
    serve({ status: 409, listed: row({ state: "done", status: "done" }) });
    load(row());
    const notices = await click("keep");
    expect(notices).toEqual([{ tone: "danger", text: "It changed meanwhile; look again." }]);
    expect(shown()).toMatchObject({ state: "done", status: "done" });
  });
  test("a second click while the first is on its way sends nothing", async () => {
    const sent = serve();
    load(row());
    const before = shown();
    const [first, second] = await Promise.all([decide("/p", before, "drop"), decide("/p", before, "drop")]);
    expect(first?.ok).toBe(true);
    expect(second).toBeNull();
    expect(sent).toHaveLength(1);
    let runs = 0;
    once({ detail: 1 }, () => runs++);
    once({ detail: 2 }, () => runs++);
    expect(runs).toBe(1);
  });
  test("Continue only claims the manager was asked; Not right yet asks for what is missing when the box points at it", async () => {
    serve();
    load(row({ state: "kept", status: "backlog" }));
    expect((await click("continue"))[0]!.text).toBe("The manager has been asked to go on.");
    await settle();
    load(row({ state: "done", status: "done" }));
    expect((await click("reopen"))[0]!.text).toBe("Opened again.");
    await settle();
    load(row({ state: "done", status: "done" }));
    expect((await click("reopen", undefined, () => {}))[0]!.text).toBe("Opened again. Write what is missing.");
  });
  test("the same words twice are two notices", () => {
    const said: Notice = { tone: "success", text: "Kept for later." };
    const first = nextNotice(null, said);
    expect(nextNotice(first, said).n).not.toBe(first.n);
  });
  test("Drop says how many helpers still finish", async () => {
    serve({ finishing: 2 });
    load(row());
    expect((await click("drop"))[0]!.text).toBe("Dropped. 2 helpers are still finishing.");
  });
  test("Do first sets the top priority; Undo restores the old one", async () => {
    const sent = serve();
    load(row());
    const [notice] = await click("first");
    notice!.undo!();
    await settle();
    expect(sent).toEqual([{ path: "/api/tasks/1/priority", body: { priority: 0 } }, { path: "/api/tasks/1/priority", body: { priority: 2 } }]);
  });
  test("Not right yet opens it again and points the message box at it, only when it worked", async () => {
    let asked = 0;
    serve({ status: 409, listed: row({ state: "done", status: "done" }) });
    load(row({ state: "done", status: "done" }));
    await click("reopen", undefined, () => asked++);
    expect(asked).toBe(0);
    serve();
    await click("reopen", undefined, () => asked++);
    expect(asked).toBe(1);
  });
});

describe("dates and history", () => {
  test("put off means 09:00 local", () => {
    const picked = new Date(atNineOn("2027-01-02")!);
    expect([picked.getFullYear(), picked.getMonth(), picked.getDate(), picked.getHours(), picked.getMinutes()]).toEqual([2027, 0, 2, 9, 0]);
    const next = new Date(atNine(1, new Date(2026, 11, 31, 23, 30).getTime()));
    expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours()]).toEqual([2027, 0, 1, 9]);
    expect(atNineOn("")).toBeNull();
  });
  test("details and the task's history word a decision alike", () => {
    const until = new Date(2027, 0, 2, 9).getTime();
    const out = renderToStaticMarkup(<Decisions decisions={[{ act: "later", by: "manager", at: NOW, until, why: "waiting for keys" }]} />);
    const said = "The manager put it off until 2 Jan. Why: waiting for keys";
    expect(out).toContain(said);
    const h = { id: 1, kind: "field", field: "decision", old: null, new: "later", why: "waiting for keys", ref: JSON.stringify({ until }), by: "manager:m1", at: NOW } as TaskHistory;
    expect(historyText(h)).toBe(said);
  });
});
