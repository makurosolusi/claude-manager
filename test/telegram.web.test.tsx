import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanTokenPaste } from "../src/server/telegram.leak.ts";
import { Checklist, PairStep, TestStep } from "../src/web/components/telegram.pair.tsx";
import { TelegramPrefs } from "../src/web/components/telegram.prefs.tsx";
import { BotFatherStep, BotStep, saveTokenField, TokenStep } from "../src/web/components/telegram.steps.tsx";
import { qrPath } from "../src/web/components/telegram.qr.tsx";
import { Stepper } from "../src/web/components/telegram.wizard.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { checklist, getTelegram, POLL_FRESH_MS, recoveryText, stepOf, TELEGRAM_API, tokenShape } from "../src/web/lib/telegram.client.ts";
import { searchSettings } from "../src/web/lib/settings.registry.ts";
import type { TelegramStatus } from "../src/telegram/telegram.verbs.types.ts";

// test-only fixtures
const TOKEN = `123456789:${"AbC_d-".repeat(6).slice(0, 35)}`;
const BOT = { id: 1, username: "my_test_bot", name: "My Test" };
const NOW = Date.parse("2026-12-14T10:00:00Z");
const base: TelegramStatus = { tokenState: "ok", bot: BOT, owner: null, pair: null, lastPollAt: null, conflict: false, afk: false, testAt: null, target: { pinned: null, resolved: null }, remoteLinks: [], closeApps: false };
const OWNER = { id: 42, name: "Alice", username: "alice" };
const noop = () => {};
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("wizard state from the server", () => {
  test("stepOf resumes where the owner left off", () => {
    expect(stepOf({ ...base, tokenState: "missing", bot: null })).toBe(1);
    expect(stepOf({ ...base, tokenState: "dead" })).toBe(2);
    expect(stepOf({ ...base, tokenState: "unreadable", bot: null })).toBe(2);
    expect(stepOf(base)).toBe(3); // a valid token, no link yet: the bot check
    const pair = { link: "https://t.me/my_test_bot?start=abc", expiresAt: new Date(NOW).toISOString(), candidate: null };
    expect(stepOf({ ...base, pair })).toBe(4);
    expect(stepOf({ ...base, pair: { ...pair, candidate: { userId: 7, name: "Eve", username: null } } })).toBe(4); // confirm
    expect(stepOf({ ...base, owner: OWNER })).toBe(5);
    expect(stepOf({ ...base, owner: OWNER, testAt: new Date(NOW).toISOString() })).toBe(5);
  });

  test("the checklist ticks token, fresh polling, owner and test", () => {
    const fresh = new Date(NOW - 1000).toISOString();
    expect(checklist(base, NOW).map((c) => c.ok)).toEqual([true, false, false, false]);
    expect(checklist({ ...base, lastPollAt: fresh, owner: OWNER, testAt: fresh }, NOW).every((c) => c.ok)).toBe(true);
    expect(checklist({ ...base, lastPollAt: new Date(NOW - POLL_FRESH_MS - 1).toISOString() }, NOW)[1]!.ok).toBe(false);
    expect(checklist({ ...base, lastPollAt: fresh, conflict: true }, NOW)[1]).toMatchObject({ ok: false, hint: expect.stringContaining("Another program") });
  });

  test("tokenShape cleans quotes and spaces and spots a non-token", () => {
    expect(tokenShape("", cleanTokenPaste)).toEqual({ kind: "empty" });
    expect(tokenShape(` "${TOKEN}" `, cleanTokenPaste)).toEqual({ kind: "ok", token: TOKEN, trimmed: true });
    expect(tokenShape(TOKEN, cleanTokenPaste)).toEqual({ kind: "ok", token: TOKEN, trimmed: false });
    expect(tokenShape("abc", cleanTokenPaste)).toEqual({ kind: "bad" });
  });

  test("recovery texts name the cause and the next move", () => {
    expect(recoveryText(new ApiWriteError("PUT", "/api/telegram/token", 400, "bad", "token-format"))).toContain("doesn't look like a bot token");
    expect(recoveryText(new ApiWriteError("PUT", "/api/telegram/token", 400, "Unauthorized"))).toContain("wrong or was revoked");
    expect(recoveryText(new ApiWriteError("PUT", "/api/telegram/token", 502, "timeout"))).toContain("Couldn't reach Telegram");
    expect(recoveryText(new ApiWriteError("POST", "/api/telegram/pair", 503, "down"))).toContain("host isn't running");
  });

  test("Settings search finds Telegram, and pair leads to Other devices only", () => {
    expect(searchSettings("telegram").map((e) => e.id)).toContain("telegram");
    expect(searchSettings("pair").map((e) => e.id)).toEqual(["devices"]);
  });
});

describe("wizard render", () => {
  test("the stepper marks the current step and ticks the done ones", () => {
    const out = html(createElement(Stepper, { step: 3 }));
    expect(out).toContain('aria-current="step"');
    expect(out.match(/\(done\)/g)).toHaveLength(2);
  });

  test("the QR code is one path over a square of at least 21 modules plus the quiet zone", () => {
    const qr = qrPath("https://t.me/BotFather");
    expect(qr.size).toBeGreaterThanOrEqual(25);
    expect(qr.d).toMatch(/^(M\d+ \d+h1v1h-1z)+$/);
    expect(qrPath("https://t.me/BotFather")).toEqual(qr);
  });

  test("step 1 links BotFather with a QR code and the /newbot steps", () => {
    const out = html(createElement(BotFatherStep, { onNext: noop }));
    expect(out).toContain('href="https://t.me/BotFather"');
    expect(out).toContain("<svg");
    expect(out).toContain('aria-label="QR code that opens BotFather in Telegram"');
    expect(out).toContain("/newbot");
  });

  test("step 2 is a masked, labelled field with the CLI alternative", () => {
    const out = html(createElement(TokenStep, { disabled: false, onSaved: noop }));
    const id = /<label for="([^"]+)"[^>]*>Bot token<\/label>/.exec(out)?.[1];
    expect(id).toBeDefined();
    expect(out).toMatch(new RegExp(`<input type="password"[^>]*id="${id}"[^>]*autoComplete="off"`));
    expect(out).toContain("claude-manager secret set telegram-bot-token");
    expect(out).not.toMatch(/<input[^>]*value=/); // uncontrolled: a typed token never lands in the value attribute
  });

  test("the token field: never in the value attribute, emptied after a save, kept after a failure", async () => {
    expect(html(createElement(TokenStep, { disabled: false, onSaved: noop }))).not.toContain(TOKEN);
    const field = { value: TOKEN };
    const sent: string[] = [];
    expect(await saveTokenField(field, TOKEN, async (t) => (sent.push(t), "saved"))).toBe("saved");
    expect(sent).toEqual([TOKEN]);
    expect(field.value).toBe("");
    const kept = { value: TOKEN };
    await expect(saveTokenField(kept, TOKEN, async () => { throw new Error("refused"); })).rejects.toThrow("refused");
    expect(kept.value).toBe(TOKEN);
  });

  test("step 3 shows the bot from getMe and, when leaked, the /revoke advice", () => {
    expect(html(createElement(BotStep, { bot: BOT, leaked: false, onNext: noop }))).toContain("@my_test_bot");
    expect(html(createElement(BotStep, { bot: BOT, leaked: true, onNext: noop }))).toContain("/revoke");
  });

  test("step 4: the one-time link and QR, then the owner's confirmation, then Paired as", () => {
    const pair = { link: "https://t.me/my_test_bot?start=abc", expiresAt: new Date(NOW).toISOString(), candidate: null };
    const open = html(createElement(PairStep, { status: { ...base, pair }, disabled: false, onChange: noop }));
    expect(open).toContain('href="https://t.me/my_test_bot?start=abc"');
    expect(open).toContain("<svg");
    const ask = html(createElement(PairStep, { status: { ...base, pair: { ...pair, candidate: { userId: 42, name: "Alice", username: "alice" } } }, disabled: false, onChange: noop }));
    expect(ask).toContain("Pair with @alice (Alice)?");
    expect(ask).toContain(">Confirm</button>");
    expect(html(createElement(PairStep, { status: { ...base, owner: OWNER }, disabled: false, onChange: noop }))).toContain("Paired as @alice (Alice).");
  });

  test("step 5: Send test is off until paired; the checklist says what is done for screen readers", () => {
    expect(html(createElement(TestStep, { status: base, disabled: false, now: NOW, onSent: noop }))).toMatch(/<button[^>]*disabled[^>]*>Send test/);
    const list = html(createElement(Checklist, { status: { ...base, owner: OWNER }, now: NOW }));
    expect(list).toContain("Your Telegram account connected<span class=\"sr-only\">: done</span>");
    expect(list).toContain("Test message delivered<span class=\"sr-only\">: not yet</span>");
  });

  test("the settings: target, kinds, quiet hours, AFK switch, Replace token and Unpair", () => {
    const settings = { enabled: true, kinds: ["approvals" as const], quietHours: "22:00-07:00", summaryEveryMin: 240, managerId: null, screenshots: "ask" as const, screenshotDirs: [], screenshotDefaults: true, reminders: true, morning: true };
    const out = html(createElement(TelegramPrefs, { status: { ...base, owner: OWNER, afk: true }, settings, disabled: false, onChange: noop, onReplaceToken: noop }));
    expect(out).toContain(">Messages go to</label>");
    expect(out).toContain("<legend");
    expect(out).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Approvals waiting for you/);
    expect(out).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Reminders when they come due/);
    expect(out).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Morning summary, on days with something to say/);
    expect(out).toContain('value="22:00"');
    expect(out).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(out).toContain(">Replace token</button>");
    expect(out).toContain(">Unpair</button>");
  });
});

describe("reading /api/telegram", () => {
  test("the read carries the page token (the server refuses it without one)", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const view = { status: base, settings: {} };
    const got = await getTelegram(undefined, {
      token: async () => "page-token-for-tests", // test-only
      fetch: async (url, init) => (seen.push({ url, init }), Response.json(view)),
    });
    expect(got).toEqual(view as never);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(TELEGRAM_API);
    expect(seen[0]!.init.headers).toEqual({ "X-CM-Token": "page-token-for-tests" });
  });

  test("a refused read throws with the server's message", async () => {
    const io = { token: async () => null, fetch: async () => Response.json({ error: "missing or invalid token" }, { status: 403 }) };
    await expect(getTelegram(undefined, io)).rejects.toThrow("GET /api/telegram failed (403): missing or invalid token");
  });
});
