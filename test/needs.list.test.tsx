import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem, NeedKind, NeedsView } from "../src/needs/needs.types.ts";
import { backAt, ClosedLine, laterDone, runNeedAct, type NeedsActions } from "../src/web/components/needs.act.tsx";
import { AcceptAllButton, AcceptAllList } from "../src/web/components/needs.all.tsx";
import { LaterList, NeedsFoot, useNeedsCard, type NeedsBrief } from "../src/web/components/needs.list.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { NeedRowView, type NeedRowProps } from "../src/web/components/needs.row.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { SendBackForm } from "../src/web/components/tasks.sendback.tsx";
import { needRow, type NeedRow } from "../src/web/lib/overview.suggest.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { clockAt } from "../src/web/lib/workspace.dock.read.ts";

// The rows of the "Needs you" list and what their buttons send (IMPROVE B5-B7, W3).

// test-only fixtures
const NOW = new Date(2026, 11, 23, 14, 2).getTime();
const item = (kind: NeedKind, keys: string[], over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: keys[0]!, keys, kind, at: NOW - 2 * 3_600_000, managerId: "m1", taskId: null, title: "May I start?", tone: "warning", canSnooze: false, ...over });
const actions: NeedsActions = { busy: new Set(), act: () => {}, answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };
const html = (row: NeedRow, over: Partial<NeedRowProps> = {}) => renderToStaticMarkup(createElement(NeedRowView, { row, who: "Checkout", now: NOW, readOnly: false, actions, requests: [], ...over }));
const text = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const question: NeedRow = {
  item: item("question", ["question:7"], { detail: "Your answer does not allow a push or release by itself." }), field: { id: 7, open: false }, link: { label: "Open", href: "#/c", jump: true },
  buttons: [{ label: "Yes", best: true, act: { kind: "answer", id: 7, answer: "Yes" } }, { label: "No", best: false, act: { kind: "answer", id: 7, answer: "No" } }],
};
/** A finished request parked on him, as the host sends it. */
const review = needRow(item("question", ["task:76"], { taskId: 76, title: "New colours", review: true, canSnooze: true }), { chats: [], approvals: [], requests: [], taskHref: (id) => `#/tasks/${id}` });

describe("a row", () => {
  test("a finished request that waits for his check has Done and Not right yet in place; any other parked task only Open", () => {
    const out = html(review);
    // The title opens it; Done stays in sight, the rest is under "⋯" (the menu's entries are in the page, closed).
    expect(text(out)).toBe(`Needs you New colours Checkout · ${clockAt(NOW - 2 * 3_600_000)} · waits 2h Done Not right yet Later Tonight Tomorrow Dismiss`);
    expect(out).toMatch(/<a href="#\/tasks\/T-76"[^>]*>New colours<\/a>/);
    expect(out).toMatch(/aria-label="More actions: New colours"/);
    expect(html(review, { readOnly: true })).not.toContain("<button");
    const { review: _, ...todo } = review.item;
    expect(text(html(needRow(todo, { chats: [], approvals: [], requests: [], taskHref: () => "#/t" })))).toBe(`Needs you New colours Checkout · ${clockAt(NOW - 2 * 3_600_000)} · waits 2h Later Tonight Tomorrow Dismiss`);
  });
  test("with room of its own the actions sit beside the words; the width is the row's, not the screen's", () => {
    const out = html(review);
    expect(out).toMatch(/<li [^>]*class="@container /);
    expect(out).toContain("@2xl:grid-cols-[minmax(0,1fr)_fit-content(50%)]");
    expect(out).toMatch(/<div class="[^"]*@2xl:col-\[2\]![^"]*"><div[^>]*><button/);
  });
  test("the Send back box has a visible label", () => {
    const out = renderToStaticMarkup(createElement(SendBackForm, { note: "", onNote: () => {}, busy: false, onSend: () => {}, onEsc: () => {}, onCancel: () => {} }));
    const id = /<textarea id="([^"]+)"/.exec(out)![1]!;
    expect(out).toMatch(new RegExp(`<label for="${id}"[^>]*>What should change\\?</label>`));
  });
  test("its own words first, then who asks and for how long, the host's note, and the buttons in place", () => {
    const out = html(question);
    expect(text(out)).toBe(`Needs you May I start? Checkout · ${clockAt(NOW - 2 * 3_600_000)} · waits 2h Your answer does not allow a push or release by itself. Yes recommended No Write… Later Tonight Tomorrow Dismiss`);
    for (const b of out.match(/<(button|a) (?![^>]*role="menuitem")[^>]*>/g)!) expect(b).toMatch(/max-sm:after:absolute/); // small to the eye, 44 px for a finger
  });
  test("Resume is 44 px high on a phone and on touch, not only in its hit area", () => {
    const out = html({ item: item("crash", ["crash:m1:1"]), buttons: [{ label: "Resume", act: { kind: "resume", chat: "m1" } }] });
    const resume = /<button[^>]*>Resume/.exec(out)![0];
    expect(resume).toContain("max-sm:min-h-11");
    expect(resume).toContain("pointer-coarse:min-h-11");
  });
  test("an approval says what it does; what cannot be undone asks twice, with everything it asks for under Details", () => {
    const push: NeedRow = {
      item: item("approval", ["approval:a"], { title: "Bash wants your approval" }), title: "Send commits to GitHub", details: "git push <b>", shown: false, warning: "This cannot be undone.",
      buttons: [{ label: "Send", twice: true, act: { kind: "approve", ids: ["a"], allow: true } }, { label: "Don't send", act: { kind: "approve", ids: ["a"], allow: false } }],
    };
    const out = html(push);
    expect(out).toContain("Send commits to GitHub");
    expect(out).not.toContain("Bash wants your approval");
    expect(out.match(/data-twice="true"/g)).toHaveLength(1);
    expect(out).toMatch(/<details(?![^>]* open="")[^>]*>.*git push &lt;b&gt;/);
    expect(html({ ...push, shown: true })).toMatch(/<details[^>]* open=""/);
    expect(html(push, { readOnly: true })).toContain("git push &lt;b&gt;");
    for (const b of out.match(/<(button|a) (?![^>]*role="menuitem")[^>]*>/g)!) expect(b).toMatch(/max-sm:after:absolute/);
  });
  test("read-only: the words and a way to them, no button and no field", () => {
    for (const row of [question, { ...question, field: { id: 7, open: true } }]) {
      const out = html(row, { readOnly: true });
      expect(out).not.toMatch(/<button|<input|<form/);
      expect(out).toContain('<a href="#/c"');
    }
  });
  test("an open question has its field at once; words of others stay plain text", () => {
    const out = html({ ...question, item: item("question", ["question:7"], { title: "<img src=x> **bold** [go](http://x)" }), buttons: [], field: { id: 7, open: true } });
    expect(out).toContain('id="need-answer-7"');
    expect(out).toContain("&lt;img src=x&gt; **bold** [go](http://x)");
  });
  test("Later where it can be put off, Dismiss where only that is possible, neither for an approval or a browser", () => {
    const words = (kind: NeedKind) => text(html({ item: item(kind, [`${kind}:1:2`]), buttons: [] })).split("waits 2h")[1]!.trim();
    expect(Object.fromEntries((["approval", "browser", "question", "crash", "budget", "friend", "job", "finished"] as const).map((k) => [k, words(k)])))
      .toEqual({ approval: "", browser: "", question: "Later Tonight Tomorrow Dismiss", crash: "Dismiss", budget: "Later Tonight Tomorrow", friend: "Later Tonight Tomorrow", job: "Dismiss", finished: "Later Tonight Tomorrow Dismiss" });
  });
});

describe("the page a question is about", () => {
  const CWD = "/Users/x/my shop & co";
  const chats = [{ id: "m1", cwd: CWD, status: "waiting", exit: null }] as unknown as Parameters<typeof needRow>[1]["chats"];
  const rowOf = (over: Partial<NeedItem>, known = chats) => needRow(item("question", ["question:7"], { title: "Do your chats appear?", options: ["Yes", "No"], ...over }), { chats: known, approvals: [], requests: [], taskHref: () => "#/t" });
  const PLACE = "#/workspace?card=telegram";
  /** The first of the row's actions, as its tag. */
  const first = (out: string) => /@2xl:col-\[2\]![^>]*><div[^>]*>(<[^>]*>)/.exec(out)![1]!;
  const filled = (tag: string) => /class="[^"]*\bbg-primary\b/.test(tag);

  test("a Workspace page opens in the chat that asks, with its other parts kept", () => {
    const { path, params } = parseHash(rowOf({ place: `${PLACE}&x=1` }).place!);
    expect([path, Object.fromEntries(params)]).toEqual(["/workspace", { card: "telegram", x: "1", root: CWD, chat: "m1" }]);
  });
  test("an address that names its chat, another page, and a question of no known chat are used as they are", () => {
    for (const place of ["#/workspace?card=telegram&chat=m9", "#/jobs/12", "#/workspaces"]) expect(rowOf({ place }).place).toBe(place);
    expect(rowOf({ place: PLACE, managerId: null }).place).toBe(PLACE);
    expect(rowOf({ place: PLACE }, []).place).toBe(PLACE);
  });
  test("its button comes first, is a link that says what it opens, and is the main one until an answer is recommended", () => {
    const row = rowOf({ place: PLACE });
    const tag = first(html(row));
    expect(tag).toStartWith("<a ");
    expect(tag).toContain(`href="${row.place!.replaceAll("&", "&amp;")}"`);
    expect(tag).toContain('aria-label="Open: Do your chats appear?"');
    expect(tag).toMatch(/max-sm:after:absolute/);
    expect(filled(tag)).toBe(true);
    const advised = html(rowOf({ place: PLACE, recommend: "Yes" }));
    expect(filled(first(advised))).toBe(false);
    expect(filled(/<button[^>]*>Yes/.exec(advised)![0])).toBe(true);
  });
  test("a press lets a drawer step aside and answers nothing", () => {
    let left = 0;
    const acts: unknown[] = [];
    let link: ReactElement<{ onClick: () => void }> | undefined;
    const find = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(find);
      if (!isValidElement<Record<string, unknown>>(n)) return;
      if (n.key === "place") link = n as typeof link;
      Object.values(n.props).forEach(find);
    };
    const Probe = () => { find(NeedRowView({ row: rowOf({ place: PLACE }), now: NOW, readOnly: false, actions: { ...actions, act: (...a) => void acts.push(a) }, requests: [], onLeave: () => void left++ })); return null; };
    renderToStaticMarkup(createElement(Probe));
    link!.props.onClick();
    expect([left, acts]).toEqual([1, []]);
  });
  test("without one the row has no such button and no such key; a read-only page has no buttons", () => {
    const row = rowOf({});
    expect("place" in row).toBe(false);
    expect(first(html(row))).toStartWith("<button");
    expect(html(rowOf({ place: PLACE }), { readOnly: true })).not.toContain("Open: ");
  });
  test("in Indonesian it says Buka", () => {
    setCurrentLang("id");
    try {
      expect(html(rowOf({ place: PLACE }))).toMatch(/aria-label="Buka: Do your chats appear\?"[^>]*>Buka</);
    } finally {
      setCurrentLang("en");
    }
  });
});

describe("what a button sends", () => {
  const real = globalThis.fetch;
  let sent: { path: string; body: unknown }[] = [];
  let reply: (path: string) => Response = () => Response.json({});
  beforeEach(async () => {
    sent = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (path.includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      sent.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
      return reply(path);
    }) as unknown as typeof fetch;
    await loadSession();
  });
  afterEach(() => { globalThis.fetch = real; reply = () => Response.json({}); resetSession(); });

  test("an answer, and Undo takes it back within the 5 s the host holds it", async () => {
    reply = () => Response.json({ items: [{ id: 7, answer: "Yes" }] });
    const done = await runNeedAct({ kind: "answer", id: 7, answer: "Yes" }, question.item, []);
    expect(done).toMatchObject({ text: "Answered: Yes", undoMs: 5000 });
    await done.undo!();
    expect(sent).toEqual([{ path: "/api/needs/answer", body: { answers: [{ id: 7, answer: "Yes" }] } }, { path: "/api/needs/undo", body: { ids: [7] } }]);
  });
  test("equal approvals are answered one by one, never with always; one answered elsewhere does not stop the rest", async () => {
    reply = (p) => (p.endsWith("/a") ? Response.json({ error: "already answered by loopback" }, { status: 409 }) : Response.json({}));
    await runNeedAct({ kind: "approve", ids: ["a", "b"], allow: true }, item("approval", ["approval:a", "approval:b"]), []);
    expect(sent).toEqual([{ path: "/api/approvals/a", body: { decision: "allow" } }, { path: "/api/approvals/b", body: { decision: "allow" } }]);
  });
  test("any other failure stops the group and is told", async () => {
    reply = () => Response.json({ error: "host is down" }, { status: 500 });
    await expect(runNeedAct({ kind: "approve", ids: ["a", "b"], allow: true }, item("approval", ["approval:a", "approval:b"]), [])).rejects.toThrow("host is down");
    expect(sent).toHaveLength(1);
  });
  test("Run again starts the job and takes that failure off the list", async () => {
    await runNeedAct({ kind: "run", job: "j1" }, item("job", ["job:j1:r9"]), []);
    expect(sent).toEqual([{ path: "/api/jobs/j1/run", body: {} }, { path: "/api/needs/snooze", body: { keys: ["job:j1:r9"], until: "dismiss" } }]);
  });
  test("closing finished requests is one line with Undo for the whole batch", async () => {
    reply = () => Response.json({ batch: "B1", tasks: [{ title: "Export button" }, { title: "Login" }] });
    const done = await runNeedAct({ kind: "close", ids: [4, 9] }, item("finished", ["finished:4:1", "finished:9:1"]), []);
    expect(done).toMatchObject({ text: "Closed 2 finished requests", closed: ["Export button", "Login"] });
    await done.undo!();
    expect(sent.at(-1)).toEqual({ path: "/api/needs/finish", body: { batch: "B1", undo: true } });
  });
  test("Later names what went away and when it is back; Undo has it back now", async () => {
    const tonight = new Date().setHours(19, 0, 0, 0);
    reply = () => Response.json({ until: tonight });
    const done = await laterDone(question.item, "tonight");
    expect(done.text).toBe("May I start?: back today at 19:00");
    await done.undo!();
    expect(sent.at(-1)).toEqual({ path: "/api/needs/snooze", body: { keys: ["question:7"], until: null } });
  });
  test("Accept and Send back move the task he looked at, each with Undo; the note goes after the move", async () => {
    const { item: it } = review;
    const accept = await runNeedAct({ kind: "accept", task: 76 }, it, []);
    await accept.undo!();
    const back = await runNeedAct({ kind: "back", task: 76, note: "darker" }, it, []);
    await back.undo!();
    expect([accept.text, back.text]).toEqual(["Accepted “New colours”", "Marked “New colours” not right yet"]);
    const path = "/api/tasks/76/status";
    expect(sent).toEqual([
      // Each Undo says it is one, so the host brings back the reason and the time in review (753ab903).
      { path, body: { status: "done", from: "review" } }, { path, body: { status: "review", from: "done", undo: true } },
      { path, body: { status: "in_progress", from: "review" } }, { path: "/api/tasks/76/comments", body: { text: "darker" } }, { path, body: { status: "review", from: "in_progress", undo: true } },
    ]);
  });
  test("sent back but the note was not saved: that is what he reads", async () => {
    reply = (p) => (p.endsWith("/comments") ? Response.json({ error: "host is down" }, { status: 500 }) : Response.json({}));
    await expect(runNeedAct({ kind: "back", task: 76, note: "darker" }, review.item, [])).rejects.toThrow("it is with the team again, but your note was not saved: host is down");
  });
});

describe("yes to all", () => {
  const all = { answers: [{ id: 1, answer: "Blue", question: "Which colour?" }, { id: 2, answer: "yes", question: "May I start?" }], left: 1 };
  test("one button from two answers on; the list comes before anything is sent", () => {
    const button = (n: number) => text(renderToStaticMarkup(createElement(AcceptAllButton, { all: { ...all, answers: all.answers.slice(0, n) }, actions })));
    expect([button(1), button(2)]).toEqual(["", "Yes to all (2)"]);
    expect(text(renderToStaticMarkup(createElement(AcceptAllList, { all, busy: false, onSend: () => {}, onCancel: () => {} }))))
      .toBe("Which colour? Blue May I start? yes 1 question has no recommendation and stays open. Send 2 answers Cancel");
  });
});

describe("what the Overview's headline is told", () => {
  async function brief(view?: Partial<NeedsView>): Promise<NeedsBrief> {
    const full: NeedsView = { at: NOW, count: 0, items: [], later: 0, partial: [], closed: [], ...view };
    const stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
      fetch: view ? async () => full : () => new Promise<NeedsView>(() => {}), readOnly: () => false,
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
    });
    await new Promise((r) => setImmediate(r));
    let got: NeedsBrief | undefined;
    const Card = () => { got = useNeedsCard({}).brief; return null; };
    renderToStaticMarkup(createElement(Card));
    stop();
    closeManagersSocket();
    return got!;
  }

  test("before the first read: loading, and nothing claimed", async () => {
    expect(await brief()).toMatchObject({ count: 0, allClear: false, loading: true, foot: undefined });
  });
  test("all clear: no note, and no foot without something to show", async () => {
    expect(await brief({})).toEqual({ count: 0, allClear: true, loading: false, note: undefined, foot: undefined });
  });
  test("a source nobody could read: not clear, and the note says which", async () => {
    const got = await brief({ partial: ["approval"] });
    expect(got.allClear).toBe(false);
    expect(got.note).toBeString();
  });
  test("what was put off stays reachable in the foot", async () => {
    const got = await brief({ later: 2 });
    expect(text(renderToStaticMarkup(createElement("div", null, got.foot)))).toBe("2 later");
  });
});

describe("below the list", () => {
  const view = (o: Partial<NeedsView>): NeedsView => ({ at: NOW, count: 0, items: [], later: 0, partial: [], closed: [], ...o });
  const foot = (o: Partial<NeedsView>, readOnly = false) => text(renderToStaticMarkup(createElement(NeedsFoot, { needs: { view: view(o), count: 0, error: null, fresh: true, allClear: true }, actions, readOnly })));
  const closed = [{ batch: "B", at: NOW, tasks: Array.from({ length: 9 }, (_, id) => ({ id, title: `R${id}` })) }];
  test("what closed by itself is one line with Undo; what he put off a quiet count; nothing for neither", () => {
    expect(foot({ closed, later: 2 })).toBe("Closed 9 finished requests · Undo 2 later");
    expect(foot({ closed }, true)).toBe("Closed 9 finished requests");
    expect(foot({})).toBe("");
  });
  test("one closed request is named; more open to their titles", () => {
    const one = [{ batch: "B", at: NOW, tasks: [{ id: 1, title: "Export button" }] }];
    expect(foot({ closed: one })).toBe("Closed “Export button” · Undo");
    expect(renderToStaticMarkup(createElement(ClosedLine, { titles: ["A", "B"] }))).toMatch(/<button[^>]*aria-expanded="false"[^>]*title="A\nB"/);
  });
  test("opened, it names what the host says was put off, on whatever device, with a way back; read-only without; an older host gives the number only", () => {
    const at = new Date(2026, 11, 23, 19, 0).getTime();
    const items = [{ keys: ["question:1"], title: "Which <b>colour</b>?", until: at }];
    const list = (p: { later: number; items?: NeedsView["laterItems"] }, readOnly = false) => renderToStaticMarkup(createElement(LaterList, { ...p, actions, readOnly }));
    expect(text(list({ later: 1, items }))).toBe("Which &lt;b&gt;colour&lt;/b&gt;? back " + backAt(at) + " Bring back");
    expect(list({ later: 1, items }, true)).not.toContain("<button");
    expect(text(list({ later: 2 }))).toBe("2 put off; back by itself at the time you chose.");
  });
});
