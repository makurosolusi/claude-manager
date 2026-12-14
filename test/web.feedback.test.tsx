import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeedbackView, QueueStatus, TestCode } from "../src/feedback/feedback.view.types.ts";
import { FeedbackBannerBar } from "../src/web/components/feedback.banner.tsx";
import { ApplyResults, FeedbackGuide, ShownOnce } from "../src/web/components/feedback.guide.tsx";
import { FeedbackSettings, QueueCard, TokenField } from "../src/web/components/settings.feedback.tsx";
import { saveTokenField } from "../src/web/components/telegram.steps.tsx";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import {
  bannerOf, deliveredText, failureText, FEEDBACK_API, getFeedback, nextRetryText, putFeedbackToken, REASON_TEXT, testText, tokensExist,
} from "../src/web/lib/feedback.client.ts";

// test-only fixtures
const TOKEN = "fb_test_token_0123456789abcdefghijklmnop";
const NOW = Date.parse("2026-12-14T10:00:00Z");
const QUEUE: QueueStatus = { waiting: 0, oldestAt: null, reason: null, lastError: null, nextAt: null };
const view = (over: Partial<FeedbackView> = {}): FeedbackView => ({
  url: "https://feedback.example.test", device: { set: false }, admin: { set: false, relevant: false }, queue: QUEUE, delivered: null, remotes: [], ...over,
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

  test("a token save sends the page token and the token only in the body", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url === "/api/session" ? Response.json({ token: "page-tok" }) : Response.json({ saved: true });
    }) as typeof fetch;
    expect(await putFeedbackToken("device", TOKEN)).toEqual({ saved: true });
    const put = calls.find((c) => c.url === `${FEEDBACK_API}/token`)!;
    expect(put.init?.method).toBe("PUT");
    expect((put.init?.headers as Record<string, string>)["X-CM-Token"]).toBe("page-tok");
    expect(JSON.parse(put.init?.body as string)).toEqual({ which: "device", token: TOKEN });
    expect(put.url).not.toContain(TOKEN);
  });

  test("every test code has its own plain message, never the server's text", () => {
    const codes: TestCode[] = ["ok", "no-token", "unauthorized", "wrong-role", "rate-limited", "unreachable", "bad-url", "server-error"];
    const texts = codes.map((code) => testText("device", { code }).text);
    expect(new Set(texts).size).toBe(codes.length);
    expect(testText("device", { code: "unauthorized" })).toEqual({ tone: "danger", text: expect.stringContaining("doesn't know this token") });
    expect(testText("device", { code: "rate-limited" })).toEqual({ tone: "warning", text: expect.stringContaining("Wait a minute") });
    expect(testText("url", { code: "unreachable" }).text).toContain("Can't reach the server");
    expect(testText("url", { code: "ok" })).toEqual({ tone: "success", text: "The server is up and answering." });
    expect(testText("admin", { code: "wrong-role" }).text).toContain("device token, not the admin token");
  });

  test("409 on generate means tokens exist; other failures get their own words", () => {
    expect(tokensExist(new ApiWriteError("POST", `${FEEDBACK_API}/generate`, 409, "exists", undefined))).toBe(true);
    expect(tokensExist(new ApiWriteError("POST", `${FEEDBACK_API}/send`, 409, "agent", undefined))).toBe(false);
    expect(failureText(new ApiWriteError("PUT", `${FEEDBACK_API}/token`, 400, "shape"))).toContain("doesn't look like a feedback token");
    expect(failureText(new ApiWriteError("POST", `${FEEDBACK_API}/send`, 409, "x"))).toContain("Only you can change");
    expect(failureText(new TypeError("fetch failed"))).toContain("dashboard couldn't be reached");
  });

  test("next retry reads as now or a short wait", () => {
    expect(nextRetryText(null, NOW)).toBeNull();
    expect(nextRetryText(NOW - 1, NOW)).toBe("now");
    expect(nextRetryText(NOW + 5 * 60_000, NOW)).toBe("in 5m");
  });
});

describe("banner", () => {
  test("shows while reports wait and something blocks them, hides otherwise", () => {
    expect(bannerOf(undefined)).toBeNull();
    expect(bannerOf(view())).toBeNull();
    expect(bannerOf(view({ queue: { ...QUEUE, waiting: 2, reason: null } }))).toBeNull(); // waiting, not failed yet
    expect(bannerOf(view({ queue: { ...QUEUE, waiting: 2, reason: "no-token" } }))?.text).toBe(`2 feedback reports waiting. ${REASON_TEXT["no-token"]}`);
    expect(bannerOf(view({ queue: { ...QUEUE, waiting: 1, reason: "unreachable" } }))?.fix).toContain("internet connection");
  });

  test("renders the fix and a button to Settings › Feedback; nothing when reports flow", () => {
    const out = html(createElement(FeedbackBannerBar, { view: view({ queue: { ...QUEUE, waiting: 3, reason: "no-token" } }), delivered: null, onCloseDelivered: noop }));
    expect(out).toContain("3 feedback reports waiting");
    expect(out).toContain('href="#/settings/feedback"');
    expect(out).toContain("Open Feedback settings");
    expect(html(createElement(FeedbackBannerBar, { view: view(), delivered: null, onCloseDelivered: noop }))).toBe("");
  });

  test("the one-time delivered notice", () => {
    const out = html(createElement(FeedbackBannerBar, { view: view(), delivered: 4, onCloseDelivered: noop }));
    expect(out).toContain(deliveredText(4));
    expect(out).toContain("4 waiting reports delivered");
    expect(out).not.toContain("Open Feedback settings");
  });
});

describe("settings render", () => {
  test("the token field is masked and uncontrolled: no value attribute ever", () => {
    const out = html(createElement(TokenField, { which: "device", set: true, disabled: false, onChanged: noop }));
    expect(out).toContain('type="password"');
    expect(out).toContain('autoComplete="off"');
    expect(out).not.toMatch(/<input[^>]*\svalue=/);
    expect(out).toContain("Saved on this computer (hidden)");
    expect(out).toContain("claude-manager secret set cm-feedback-token");
  });

  test("saving through saveTokenField empties the field after the PUT", async () => {
    const field = { value: TOKEN };
    const sent: string[] = [];
    await saveTokenField(field, TOKEN, async (t) => { sent.push(t); return { saved: true }; });
    expect(sent).toEqual([TOKEN]);
    expect(field.value).toBe("");
  });

  test("queue card: count, plain reason, last error, next try and Send now", () => {
    const q: QueueStatus = { waiting: 3, oldestAt: NOW - 60_000, reason: "unauthorized", lastError: "server answered 401: the device token is not known to the server", nextAt: NOW + 120_000 };
    const out = html(createElement(QueueCard, { view: view({ queue: q }), disabled: false, onChanged: noop, now: NOW }));
    expect(out).toContain("3 reports waiting");
    expect(out).toContain("know this computer&#x27;s device token");
    expect(out).toContain("Last error");
    expect(out).toContain("in 2m");
    expect(out).toContain("Send now");
    const empty = html(createElement(QueueCard, { view: view(), disabled: false, onChanged: noop, now: NOW }));
    expect(empty).toContain("Nothing waiting");
    expect(empty).not.toContain("Send now");
    const noToken = html(createElement(QueueCard, { view: view({ queue: { ...q, reason: "no-token", lastError: "no device token: raw detail" } }), disabled: false, onChanged: noop, now: NOW }));
    expect(noToken).not.toContain("raw detail"); // the plain reason and fix already say it
  });

  test("the section shows the URL row and loads the rest", () => {
    const out = html(createElement(FeedbackSettings, { write: true, urlRow: createElement("div", { id: "url-row" }) }));
    expect(out).toContain('id="url-row"');
    expect(out).toContain("Test the server");
    expect(out).toContain("Loading…");
  });

  test("guide: Generate, remotes without a token, lines shown once with copy and restart, per-remote results", () => {
    const g = html(createElement(FeedbackGuide, { view: view({ remotes: [{ name: "office", hasToken: false }, { name: "vps", hasToken: true }] }), disabled: false, onChanged: noop }));
    expect(g).toContain("Generate tokens");
    expect(g).toContain("1 remote without a token");
    expect(g).toContain("Apply to all remotes");
    expect(html(createElement(FeedbackGuide, { view: view(), disabled: false, onChanged: noop }))).not.toContain(">Apply to all remotes</button>");
    const lines = [{ line: `FEEDBACK_DEVICE_TOKENS=laptop:${TOKEN}`, label: "Copy the device tokens line" }, { line: `FEEDBACK_ADMIN_TOKEN=${TOKEN}`, label: "Copy the admin token line" }];
    const once = html(createElement(ShownOnce, { lines, restart: "Save and restart", onHide: noop }));
    expect(once).toContain("Shown once");
    expect(once).toContain(`FEEDBACK_DEVICE_TOKENS=laptop:${TOKEN}`);
    expect(once).toContain('aria-label="Copy the admin token line"');
    expect(once).toContain("Save and restart");
    const res = html(createElement(ApplyResults, { answer: { results: [{ node: "office", ok: true }, { node: "vps", ok: false, reason: "update claude-manager there" }], line: null } }));
    expect(res).toContain("token stored");
    expect(res).toContain("not done: update claude-manager there");
  });
});
