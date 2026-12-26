import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeedbackView, InboxItem, InboxRow, QueueStatus, TestCode } from "../src/feedback/feedback.view.types.ts";
import { FeedbackBannerBar } from "../src/web/components/feedback.banner.tsx";
import { DetailView, fixOf, InboxRow as InboxRowView, NoReader, ReportPlace, useReports } from "../src/web/components/feedback.inbox.tsx";
import { InboxFeedback } from "../src/web/components/inbox.feedback.tsx";
import { FEEDBACK_INBOX_SAY } from "../src/web/lib/feedback.inbox.words.ts";
import { REPORTS_SAY } from "../src/web/lib/inbox.words.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { heldName } from "../src/web/lib/workspace.dock.read.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { FeedbackSettings, QueueCard, TokenField } from "../src/web/components/settings.feedback.tsx";
import { saveTokenField } from "../src/web/components/telegram.steps.tsx";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import {
  actOnItem, ASK_API, askManager, bannerOf, failureText, FEEDBACK_API, getFeedback, getInbox, getItem, inboxFailureText, INBOX_API, INBOX_ITEM_API, nextRetryText, putReaderToken, REASON_TEXT, testText,
} from "../src/web/lib/feedback.client.ts";

// test-only fixtures
const TOKEN = "fb_test_token_0123456789abcdefghijklmnop";
const NOW = Date.parse("2026-12-14T10:00:00Z");
const QUEUE: QueueStatus = { waiting: 0, oldestAt: null, reason: null, lastError: null, nextAt: null };
const view = (over: Partial<FeedbackView> = {}): FeedbackView => ({
  url: "https://feedback.example.test", reader: { set: false, via: null }, isNode: false, projects: [], queue: QUEUE, delivered: null, newCount: 0, ...over,
});
const item = (over: Partial<InboxRow> = {}): InboxRow => ({
  id: 7, kind: "bug", title: "doctor stops at the host check", status: "new", project: "demo-3f2a1c", machine: "laptop", cmVersion: "3.22.1", count: 1, labels: [],
  claimedBy: null, createdAt: NOW, updatedAt: NOW, place: { folder: "demo", managerId: "m1", managerName: "Demo manager" }, asked: null, ...over,
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => {};
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

describe("feedback client", () => {
  test("the read sends the page token and no-store", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const io = { token: async () => "page-tok", fetch: async (url: string, init: RequestInit) => (seen.push({ url, init }), Response.json(view())) };
    expect((await getFeedback(undefined, io)).url).toBe("https://feedback.example.test");
    expect(seen[0]!.url).toBe(FEEDBACK_API);
    expect(seen[0]!.init.headers).toEqual({ "X-CM-Token": "page-tok" });
    expect(seen[0]!.init.cache).toBe("no-store");
  });

  test("a refused read keeps the server code, and the owner reads plain words", async () => {
    const io = { token: async () => "t", fetch: async () => Response.json({ error: "raw server text", code: "local-only" }, { status: 403 }) };
    const err = await getFeedback(undefined, io).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiWriteError);
    expect(failureText(err)).toContain("computer that runs claude-manager");
    expect(failureText(err)).not.toContain("raw server text");
  });

  test("the inbox read asks for one status and accepts a list or {items}", async () => {
    const urls: string[] = [];
    const io = (body: unknown) => ({ token: async () => "t", fetch: async (url: string) => (urls.push(url), Response.json(body)) });
    expect(await getInbox("claimed", undefined, io([item()]))).toEqual([item()]);
    expect(await getInbox("", undefined, io({ items: [item({ id: 8 })] }))).toEqual([item({ id: 8 })]);
    expect(urls).toEqual([`${INBOX_API}?status=claimed`, INBOX_API]);
  });

  test("an inbox action posts id, action and the note; the reader token is never in the page's request", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url === "/api/session" ? Response.json({ token: "page-tok" }) : Response.json({});
    }) as typeof fetch;
    await actOnItem(7, "resolve", "fixed in 3.22.2");
    await actOnItem(7, "take");
    const posts = calls.filter((c) => c.url === INBOX_API);
    expect(JSON.parse(posts[0]!.init?.body as string)).toEqual({ id: 7, action: "resolve", note: "fixed in 3.22.2" });
    expect(JSON.parse(posts[1]!.init?.body as string)).toEqual({ id: 7, action: "take" });
    expect((posts[0]!.init?.headers as Record<string, string>)["X-CM-Token"]).toBe("page-tok");
  });

  test("a taken item shows the server's own words; other failures stay plain", () => {
    expect(inboxFailureText(new ApiWriteError("POST", INBOX_API, 409, "taken by laptop", "taken"))).toBe("taken by laptop");
    expect(inboxFailureText(new ApiWriteError("POST", INBOX_API, 403, "not an owner of this project", "not-owner"))).toBe("not an owner of this project");
    expect(inboxFailureText(new ApiWriteError("GET", INBOX_API, 401, "bad"))).toContain("reader token");
    expect(inboxFailureText(new TypeError("fetch failed"))).toContain("dashboard couldn't be reached");
  });

  test("a token save sends the page token and the token only in the body", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url === "/api/session" ? Response.json({ token: "page-tok" }) : Response.json({ saved: true });
    }) as typeof fetch;
    expect(await putReaderToken(TOKEN)).toEqual({ saved: true });
    const put = calls.find((c) => c.url === `${FEEDBACK_API}/token`)!;
    expect(put.init?.method).toBe("PUT");
    expect((put.init?.headers as Record<string, string>)["X-CM-Token"]).toBe("page-tok");
    expect(JSON.parse(put.init?.body as string)).toEqual({ which: "reader", token: TOKEN });
    expect(put.url).not.toContain(TOKEN);
  });

  test("every test code has its own plain message, never the server's text", () => {
    const codes: TestCode[] = ["ok", "no-token", "unauthorized", "rate-limited", "unreachable", "bad-url", "server-error"];
    const texts = codes.map((code) => testText("reader", { code }).text);
    expect(new Set(texts).size).toBe(codes.length);
    expect(testText("reader", { code: "unauthorized" })).toEqual({ tone: "danger", text: expect.stringContaining("doesn't know this token") });
    expect(testText("reader", { code: "no-token" }).tone).toBe("warning"); // still fine: reports send without it
    expect(testText("url", { code: "unreachable" }).text).toContain("Can't reach the server");
    expect(testText("url", { code: "ok" })).toEqual({ tone: "success", text: "The server is up and answering." });
  });

  test("failures get their own words", () => {
    expect(failureText(new ApiWriteError("PUT", `${FEEDBACK_API}/token`, 400, "shape"))).toContain("doesn't look like a feedback token");
    expect(failureText(new ApiWriteError("POST", `${FEEDBACK_API}/send`, 409, "x"))).toContain("Only you can change");
  });

  test("next retry reads as now or a short wait", () => {
    expect(nextRetryText(null, NOW)).toBeNull();
    expect(nextRetryText(NOW - 1, NOW)).toBe("now");
    expect(nextRetryText(NOW + 5 * 60_000, NOW)).toBe("in 5m");
  });
});

describe("banner", () => {
  test("shows only for a server address that can't be used; nothing nags otherwise", () => {
    expect(bannerOf(undefined)).toBeNull();
    expect(bannerOf(view())).toBeNull();
    for (const reason of ["paused", "rate-limited", "unauthorized", "unreachable", "server-error"] as const) {
      expect(bannerOf(view({ queue: { ...QUEUE, waiting: 2, reason } }))).toBeNull();
    }
    expect(bannerOf(view({ queue: { ...QUEUE, waiting: 2, reason: "bad-url" } }))?.text).toBe(REASON_TEXT()["bad-url"]);
  });

  test("renders the fix and a button to Settings › Feedback for a broken address, nothing for a delivered notice", () => {
    const out = html(createElement(FeedbackBannerBar, { view: view({ queue: { ...QUEUE, waiting: 3, reason: "bad-url" } }) }));
    expect(out).toContain("can&#x27;t be used");
    expect(out).toContain('href="#/settings/feedback"');
    expect(out).toContain("Open Feedback settings");
    expect(html(createElement(FeedbackBannerBar, { view: view({ delivered: { count: 4, at: NOW } }) }))).toBe("");
  });
});

describe("settings render", () => {
  test("the reader token field is masked and uncontrolled: no value attribute ever, and it says reports send without it", () => {
    const out = html(createElement(TokenField, { set: true, disabled: false, onChanged: noop }));
    expect(out).toContain('type="password"');
    expect(out).toContain('autoComplete="off"');
    expect(out).not.toMatch(/<input[^>]*\svalue=/);
    expect(out).toContain("Saved on this computer (hidden)");
    expect(out).toContain("claude-manager secret set cm-feedback-reader");
    const empty = html(createElement(TokenField, { set: false, disabled: false, onChanged: noop }));
    expect(empty).toContain("Not set. Reports are still sent.");
    expect(empty).not.toContain("text-tone-warning-fg");
  });

  test("saving through saveTokenField empties the field after the PUT", async () => {
    const field = { value: TOKEN };
    const sent: string[] = [];
    await saveTokenField(field, TOKEN, async (t) => { sent.push(t); return { saved: true }; });
    expect(sent).toEqual([TOKEN]);
    expect(field.value).toBe("");
  });

  test("queue card: count, plain reason, last error, next try and Send now", () => {
    const q: QueueStatus = { waiting: 3, oldestAt: NOW - 60_000, reason: "unreachable", lastError: "no answer in 10 seconds", nextAt: NOW + 120_000 };
    const out = html(createElement(QueueCard, { view: view({ queue: q }), disabled: false, onChanged: noop, now: NOW }));
    expect(out).toContain("3 reports waiting");
    expect(out).toContain("can&#x27;t be reached");
    expect(out).toContain("Last error");
    expect(out).toContain("in 2m");
    expect(out).toContain("Send now");
    const empty = html(createElement(QueueCard, { view: view(), disabled: false, onChanged: noop, now: NOW }));
    expect(empty).toContain("Nothing waiting");
    expect(empty).not.toContain("Send now");
  });

  test("queue card: an unauthorized queue says the server needs its update and offers no Send now", () => {
    const q: QueueStatus = { waiting: 2, oldestAt: NOW - 60_000, reason: "unauthorized", lastError: null, nextAt: NOW + 120_000 };
    const out = html(createElement(QueueCard, { view: view({ queue: q }), disabled: false, onChanged: noop, now: NOW }));
    expect(out).toContain("Waiting: the feedback server needs its update. Reports stay queued and send by themselves later.");
    expect(out).not.toContain("Send now");
    expect(out).not.toContain("Press");
  });

  test("the section shows the URL row and loads the rest; no device, admin or guide parts", () => {
    const out = html(createElement(FeedbackSettings, { write: true, urlRow: createElement("div", { id: "url-row" }) }));
    expect(out).not.toContain("Inbox");
    expect(out).toContain('id="url-row"');
    expect(out).toContain("Test the server");
    // the server address and its check sit together in the collapsed Advanced fold
    expect(out).toMatch(/<details[^>]*>.*Advanced.*id="url-row".*Test the server/s);
    expect(out).toContain("Loading…");
    for (const gone of ["Device token", "Admin token", "Generate", "Apply to all remotes", "No device token"]) expect(out).not.toContain(gone);
  });
});

describe("inbox render", () => {
  const act = noop as (i: InboxItem, a: "take" | "release" | "resolve", n?: string) => void;

  test("a new item offers Ask manager first, then Take, Resolve and Details; not Release", () => {
    const out = html(createElement(InboxRowView, { item: item(), busy: false, onAct: act }));
    expect(out).toContain("doctor stops at the host check");
    expect(out).toContain("demo-3f2a1c · laptop");
    const order = [">Ask manager<", ">Take<", ">Resolve<", ">Details<"].map((s) => out.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(out).not.toContain(">Release<");
    expect(out).not.toContain("Resolve with this");
  });

  test("an asked item says who and when, links to the chat and offers Ask again", () => {
    const asked = { managerId: "m1", at: NOW - 2 * 3_600_000, task: null };
    const out = html(createElement(InboxRowView, { item: item({ asked }), busy: false, onAct: act, now: NOW }));
    expect(out).toContain("Asked Demo manager 2h ago");
    expect(out).toContain('href="#/workspace?chat=m1"');
    expect(out).toContain(">Ask again<");
    expect(out).not.toContain(">Ask manager<");
  });

  test("a done fixing task with a commit offers Resolve with this", () => {
    const asked = { managerId: "m1", at: NOW, task: { id: 12, status: "done", commits: ["abcdef1234567890"] } };
    const out = html(createElement(InboxRowView, { item: item({ asked }), busy: false, onAct: act }));
    expect(out).toContain("Fixed in T-12 (abcdef1)");
    expect(out).toContain(">Resolve with this<");
    expect(fixOf(item({ asked }))?.note).toBe("Fixed in T-12, commit abcdef1");
    const open = { ...asked, task: { id: 12, status: "running", commits: ["abcdef1234567890"] } };
    expect(html(createElement(InboxRowView, { item: item({ asked: open }), busy: false, onAct: act }))).not.toContain("Resolve with this");
  });

  test("a report names its project folder with the owning manager", () => {
    const out = html(createElement(ReportPlace, { item: item() }));
    expect(out).toContain(">demo</h2>");
    expect(out).toContain('href="#/workspace?chat=m1"');
    expect(out).toContain("Manager: Demo manager");
    const other = html(createElement(ReportPlace, { item: item({ place: { folder: "other", managerId: null, managerName: null } }) }));
    expect(other).toContain(">other</h2>");
    expect(other).toContain("No manager running");
    expect(html(createElement(ReportPlace, { item: item({ place: null }) }))).toContain("No project folder");
  });

  test("a taken item shows who holds it and offers Release and Resolve", () => {
    const out = html(createElement(InboxRowView, { item: item({ status: "claimed", claimedBy: "office", count: 3 }), busy: false, onAct: act }));
    expect(out).toContain("Taken by office");
    expect(out).toContain("3 times");
    expect(out).toContain(">Release<");
    expect(out).not.toContain(">Take<");
  });

  test("a done item has no actions but Details", () => {
    const out = html(createElement(InboxRowView, { item: item({ status: "done" }), busy: false, onAct: act }));
    expect(out).toContain("Done");
    for (const a of [">Ask manager<", ">Take<", ">Release<", ">Resolve<"]) expect(out).not.toContain(a);
    expect(out).toContain(">Details<");
  });

  test("a busy item has its buttons off", () => {
    expect(html(createElement(InboxRowView, { item: item(), busy: true, onAct: act }))).toContain('disabled=""');
  });

  test("without a reader token the inbox says so in one line and links to Settings › Feedback", () => {
    const out = html(createElement(NoReader));
    expect(out).toContain("No reader token is saved");
    expect(out).toContain('href="#/settings/feedback"');
    expect(out).toContain("You don&#x27;t need one to send reports.");
    expect(out).not.toContain("Take");
  });

  test("the details are plain text: a body with markup stays text", () => {
    const detail = { ...item(), body: "<img src=x onerror=1>", note: null, occurrences: [], comments: [{ author: "ann", body: "ok", createdAt: NOW }] };
    const out = html(createElement(DetailView, { detail }));
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
    expect(out).not.toContain("<img");
    expect(out).toContain("ann: ok");
  });

  test("the item and ask calls use the plan's routes", async () => {
    const urls: string[] = [];
    const io = { token: async () => "t", fetch: async (url: string) => (urls.push(url), Response.json({ ...item(), body: "b", note: null, occurrences: [], comments: [] })) };
    expect((await getItem(7, undefined, io)).body).toBe("b");
    expect(urls).toEqual([`${INBOX_ITEM_API}?id=7`]);
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url === "/api/session" ? Response.json({ token: "page-tok" }) : Response.json({ managerId: "m1", managerName: "Demo manager", uuid: "u" });
    }) as typeof fetch;
    expect((await askManager(7)).managerId).toBe("m1");
    const post = calls.find((c) => c.url === ASK_API)!;
    expect(JSON.parse(post.init?.body as string)).toEqual({ id: 7 });
  });
});

test("coming back to the Inbox, the reports and their filter draw at once; a removed reader token takes the old rows away", async () => {
  const restore = installTinyDom();
  let holds = false;
  let set = true;
  const open: (() => void)[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "page-tok" });
    if (holds) await new Promise<void>((done) => open.push(done));
    return Response.json(url === FEEDBACK_API ? view({ reader: { set, via: null } }) : [item({ title: "first report" })]);
  }) as typeof fetch;
  let box = tinyBox();
  const visit = () => {
    box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(InboxFeedback, { current: null, chips: null, listClass: "", paneClass: "" })));
    return root;
  };
  try {
    const first = visit();
    await Bun.sleep(40);
    expect(box.textContent).toContain("first report");
    flushSync(() => first.unmount());
    holds = true;
    set = false;
    const again = visit();
    expect(box.textContent).toContain("first report");
    expect(box.textContent).toContain(FEEDBACK_INBOX_SAY().status.claimed);
    expect(box.textContent).not.toContain(REPORTS_SAY().loading);
    await Bun.sleep(10);
    holds = false;
    open.splice(0).forEach((done) => done());
    await Bun.sleep(40);
    expect(box.textContent).not.toContain("first report");
    flushSync(() => again.unmount());
  } finally {
    open.forEach((done) => done());
    await Bun.sleep(5);
    resetStore();
    restore();
  }
});

test("coming back, the reports of a status are there before the read; another status' rows never are; a reload keeps none", async () => {
  const restore = installTinyDom();
  let holds = false;
  const open: (() => void)[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "page-tok" });
    if (holds) await new Promise<void>((done) => open.push(done));
    return Response.json([item({ title: "first report" })]);
  }) as typeof fetch;
  let seen!: ReturnType<typeof useReports>;
  const Probe = () => { seen = useReports(true); return null; };
  const visit = () => { const root = createRoot(tinyBox()); flushSync(() => root.render(createElement(Probe))); return root; };
  const titles = () => seen.items?.map((i) => i.title);
  try {
    const first = visit();
    await Bun.sleep(25);
    expect(titles()).toEqual(["first report"]);
    flushSync(() => first.unmount());
    holds = true;
    const again = visit();
    expect(titles()).toEqual(["first report"]);
    flushSync(() => seen.setStatus("claimed"));
    expect(titles()).toBeUndefined();
    flushSync(() => seen.setStatus("new"));
    expect(titles()).toEqual(["first report"]);
    expect(ruleOf(heldName("page:inbox.feedback", "new"))).toBe("never");
    flushSync(() => again.unmount());
  } finally {
    open.forEach((done) => done());
    await Bun.sleep(5);
    resetStore();
    restore();
  }
});
