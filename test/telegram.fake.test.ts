import { afterEach, describe, expect, test } from "bun:test";
import { TELEGRAM_TOKEN_RE } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";

// The fake Bot API every Telegram test relies on: it must behave like Telegram for each case the groups script.

let fake: FakeTelegram;
afterEach(() => fake?.stop());

/** One raw Bot API call, as the real client will make it. */
async function call(method: string, params: Record<string, unknown> | FormData = {}, token = fake.token): Promise<{ status: number; body: any }> {
  const init = params instanceof FormData ? { method: "POST", body: params } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params) };
  const res = await fetch(`${fake.url}/bot${token}/${method}`, init);
  return { status: res.status, body: await res.json() };
}

describe("fake Telegram API", () => {
  test("listens on loopback with an ephemeral port and a well-formed default token", () => {
    fake = startFakeTelegram();
    expect(fake.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(fake.url).not.toContain(":5757");
    expect(TELEGRAM_TOKEN_RE.test(fake.token)).toBe(true);
  });

  test("getMe answers the bot; a wrong token gets 401", async () => {
    fake = startFakeTelegram();
    expect((await call("getMe")).body.result).toMatchObject({ id: fake.bot.id, is_bot: true, username: "fake_owner_bot", first_name: "Fake Bot" });
    const wrong = await call("getMe", {}, "1:wrong");
    expect([wrong.status, wrong.body]).toEqual([401, { ok: false, error_code: 401, description: "Unauthorized" }]);
  });

  test("getUpdates blocks until an update arrives, well before its timeout", async () => {
    fake = startFakeTelegram({ msPerSecond: 1000 });
    const started = Date.now();
    const pending = call("getUpdates", { offset: 0, timeout: 5, allowed_updates: ["message", "callback_query"] });
    setTimeout(() => fake.pushText({ id: 42, first_name: "Owner" }, "/status"), 50);
    const { body } = await pending;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(body.result).toHaveLength(1);
    expect(body.result[0].message).toMatchObject({ text: "/status", from: { id: 42, is_bot: false }, chat: { id: 42, type: "private" } });
    expect(fake.callsTo("getUpdates")[0]!.params.allowed_updates).toEqual(["message", "callback_query"]);
  });

  test("getUpdates with nothing queued returns [] after the timeout; stop ends a waiting poll", async () => {
    fake = startFakeTelegram({ msPerSecond: 20 });
    const started = Date.now();
    expect((await call("getUpdates", { timeout: 2 })).body.result).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    const slow = startFakeTelegram({ msPerSecond: 60_000 });
    const waiting = fetch(`${slow.url}/bot${slow.token}/getUpdates?timeout=1`).then((r) => r.json());
    await Bun.sleep(30);
    await slow.stop();
    expect(((await waiting) as { result: unknown[] }).result).toEqual([]);
  });

  test("getUpdates honours the offset: confirmed updates are dropped", async () => {
    fake = startFakeTelegram();
    const a = fake.pushText({ id: 1, first_name: "A" }, "one");
    const b = fake.pushText({ id: 1, first_name: "A" }, "two");
    expect((await call("getUpdates")).body.result.map((u: { update_id: number }) => u.update_id)).toEqual([a.update_id, b.update_id]);
    expect((await call("getUpdates", { offset: b.update_id })).body.result.map((u: { update_id: number }) => u.update_id)).toEqual([b.update_id]);
    expect((await call("getUpdates", { offset: b.update_id + 1 })).body.result).toEqual([]);
  });

  test("sendMessage returns a message with a new id and enforces the 4096 limit; params are recorded", async () => {
    fake = startFakeTelegram();
    const first = (await call("sendMessage", { chat_id: 42, text: "hi", parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Allow", callback_data: "n1" }]] } })).body.result;
    const second = (await call("sendMessage", { chat_id: 42, text: "again" })).body.result;
    expect(first).toMatchObject({ chat: { id: 42, type: "private" }, text: "hi" });
    expect(second.message_id).toBeGreaterThan(first.message_id);
    expect(fake.callsTo("sendMessage")[0]!.params).toMatchObject({ parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ callback_data: "n1" }]] } });
    expect((await call("sendMessage", { chat_id: 42, text: "x".repeat(4097) })).body).toMatchObject({ ok: false, error_code: 400, description: "Bad Request: message is too long" });
  });

  test("sendPhoto takes a multipart upload with a caption", async () => {
    fake = startFakeTelegram();
    const form = new FormData();
    form.set("chat_id", "42");
    form.set("caption", "build is green");
    form.set("photo", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" }));
    const { body } = await call("sendPhoto", form);
    expect(body.result).toMatchObject({ chat: { id: 42 }, caption: "build is green" });
    expect(body.result.photo).toHaveLength(1);
    const photo = fake.callsTo("sendPhoto")[0]!.params.photo as File;
    expect([photo.name, photo.size]).toEqual(["shot.png", 4]);
  });

  test("sendDocument takes a file and enforces the caption limit; no file is a 400", async () => {
    fake = startFakeTelegram();
    const form = new FormData();
    form.set("chat_id", "42");
    form.set("document", new File([new Uint8Array([1, 2, 3])], "big.png"));
    const { body } = await call("sendDocument", form);
    expect(body.result.document.file_name).toBe("big.png");
    form.set("caption", "c".repeat(1025));
    expect((await call("sendDocument", form)).status).toBe(400);
    expect((await call("sendDocument", { chat_id: 42 })).body.description).toMatch(/no document/);
  });

  test("answerCallbackQuery, setMyCommands and deleteWebhook answer true", async () => {
    fake = startFakeTelegram();
    expect((await call("answerCallbackQuery", { callback_query_id: "q1", text: "Done" })).body).toEqual({ ok: true, result: true });
    expect((await call("setMyCommands", { commands: [{ command: "status", description: "Short summary" }] })).body).toEqual({ ok: true, result: true });
    expect((await call("deleteWebhook", { drop_pending_updates: false })).body).toEqual({ ok: true, result: true });
    expect((await call("answerCallbackQuery", {})).body.error_code).toBe(400);
  });

  test("an unknown method is 404", async () => {
    fake = startFakeTelegram();
    expect((await call("sendTelepathy")).body).toEqual({ ok: false, error_code: 404, description: "Not Found" });
  });

  test("scripted 401: the next call fails, then normal service resumes; revoke makes every call 401", async () => {
    fake = startFakeTelegram();
    fake.script("getMe", fakeError.unauthorized());
    expect((await call("getMe")).status).toBe(401);
    expect((await call("getMe")).body.ok).toBe(true);
    fake.revoke();
    expect((await call("sendMessage", { chat_id: 1, text: "x" })).status).toBe(401);
  });

  test("scripted 409 and an active webhook both conflict on getUpdates; deleteWebhook clears the webhook", async () => {
    fake = startFakeTelegram();
    fake.script("getUpdates", fakeError.conflict());
    expect((await call("getUpdates")).body).toMatchObject({ ok: false, error_code: 409 });
    expect((await call("getUpdates")).body).toEqual({ ok: true, result: [] });
    fake.setWebhook(true);
    expect((await call("getUpdates")).body.description).toContain("webhook is active");
    await call("deleteWebhook");
    expect((await call("getUpdates")).body.ok).toBe(true);
  });

  test("scripted 429 carries retry_after in parameters", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.tooMany(3));
    const r = await call("sendMessage", { chat_id: 1, text: "x" });
    expect([r.status, r.body]).toEqual([429, { ok: false, error_code: 429, description: "Too Many Requests: retry after 3", parameters: { retry_after: 3 } }]);
    expect((await call("sendMessage", { chat_id: 1, text: "x" })).body.ok).toBe(true);
  });

  test("scripted 400 parse error, then the plain-text resend succeeds; replies queue in order", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.parse(), fakeError.server());
    expect((await call("sendMessage", { chat_id: 1, text: "<x>", parse_mode: "HTML" })).body).toMatchObject({ error_code: 400, description: expect.stringContaining("can't parse entities") });
    expect((await call("sendMessage", { chat_id: 1, text: "<x>" })).body.error_code).toBe(502);
    expect((await call("sendMessage", { chat_id: 1, text: "<x>" })).body.result.text).toBe("<x>");
    expect(fake.callsTo("sendMessage").map((c) => c.params.parse_mode)).toEqual(["HTML", undefined, undefined]);
  });

  test("a scripted raw result replaces the normal answer once", async () => {
    fake = startFakeTelegram();
    fake.script("getMe", { result: { id: 7, is_bot: true, first_name: "Other", username: "other_bot" } });
    expect((await call("getMe")).body.result.username).toBe("other_bot");
    expect((await call("getMe")).body.result.username).toBe("fake_owner_bot");
  });
});
