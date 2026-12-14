import { afterEach, describe, expect, test } from "bun:test";
import { createTgApi, isConflict, isDeadToken, isParseError } from "../src/telegram/telegram.api.ts";
import { clipText, escapeHtml, splitText, TG_CAPTION_MAX, TG_TEXT_MAX } from "../src/telegram/telegram.text.ts";
import { TgApiError, type TgMessage } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";

let fake: FakeTelegram;
afterEach(() => fake?.stop());

/** The rejection of `p`, failing the test when it resolves. */
async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected a rejection");
}

describe("createTgApi", () => {
  test("returns the result of a JSON call and sends the params", async () => {
    fake = startFakeTelegram();
    const api = createTgApi(fake.token, fake.url);
    const msg = await api.call<TgMessage>("sendMessage", { chat_id: 7, text: "hi" });
    expect(msg).toMatchObject({ chat: { id: 7 }, text: "hi" });
    expect(fake.callsTo("sendMessage")[0]!.params).toEqual({ chat_id: 7, text: "hi" });
  });

  test("sends FormData as multipart", async () => {
    fake = startFakeTelegram();
    const form = new FormData();
    form.set("chat_id", "7");
    form.set("photo", new Blob([new Uint8Array([1, 2])], { type: "image/png" }), "a.png");
    await createTgApi(fake.token, fake.url).call("sendPhoto", form);
    expect(fake.callsTo("sendPhoto")[0]!.params.photo).toBeInstanceOf(File);
  });

  test("maps 401, 409, 429 retry_after and 400 parse errors to TgApiError", async () => {
    fake = startFakeTelegram();
    const api = createTgApi(fake.token, fake.url);
    fake.script("getMe", fakeError.conflict(), fakeError.tooMany(7), fakeError.parse());
    const conflict = await rejection(api.call("getMe", {}));
    expect(conflict).toBeInstanceOf(TgApiError);
    expect([(conflict as TgApiError).code, isConflict(conflict)]).toEqual([409, true]);
    const tooMany = (await rejection(api.call("getMe", {}))) as TgApiError;
    expect([tooMany.code, tooMany.retryAfter]).toEqual([429, 7]);
    const parse = await rejection(api.call("getMe", {}));
    expect([isParseError(parse), isDeadToken(parse)]).toEqual([true, false]);
    const dead = await rejection(createTgApi("1:wrong", fake.url).call("getMe", {}));
    expect([(dead as TgApiError).code, isDeadToken(dead), isParseError(dead)]).toEqual([401, true, false]);
  });

  test("a 400 that is not about entities is not a parse error", async () => {
    fake = startFakeTelegram();
    const err = await rejection(createTgApi(fake.token, fake.url).call("sendMessage", { chat_id: 7, text: "" }));
    expect([(err as TgApiError).code, isParseError(err)]).toEqual([400, false]);
  });

  test("the token never appears in a network error", async () => {
    fake = startFakeTelegram();
    const url = fake.url;
    await fake.stop();
    const err = await rejection(createTgApi(fake.token, url).call("getMe", {}));
    expect(err.message).toMatch(/^telegram getMe: network error/);
    expect(err.message).not.toContain(fake.token);
    expect(err.message).not.toContain(fake.token.split(":")[1]!);
    expect(err.cause).toBeUndefined();
  });

  test("the token is scrubbed from an error description", async () => {
    fake = startFakeTelegram();
    fake.script("getMe", { code: 400, description: `Bad Request: echo bot${fake.token}/getMe` });
    const err = await rejection(createTgApi(fake.token, fake.url).call("getMe", {}));
    expect(err.message).toContain("***");
    expect(err.message).not.toContain(fake.token);
  });

  test("a caller's signal aborts the call", async () => {
    fake = startFakeTelegram({ msPerSecond: 60_000 });
    const ctl = new AbortController();
    const pending = rejection(createTgApi(fake.token, fake.url).call("getUpdates", { timeout: 1 }, 10_000, ctl.signal));
    setTimeout(() => ctl.abort(), 20);
    expect((await pending).message).toBe("telegram getUpdates: aborted");
  });

  test("a call that outlives its timeout fails with a clear message", async () => {
    fake = startFakeTelegram({ msPerSecond: 60_000 });
    const err = await rejection(createTgApi(fake.token, fake.url).call("getUpdates", { timeout: 1 }, 50));
    expect(err.message).toBe("telegram getUpdates: network error: timed out after 50 ms");
  });
});

describe("telegram text", () => {
  test("escapes the HTML parse-mode characters only", () => {
    expect(escapeHtml(`a<b>&c "d" 'e'`)).toBe(`a&lt;b&gt;&amp;c "d" 'e'`);
  });

  test("short text is one part; empty text is none", () => {
    expect(splitText("  hello  ")).toEqual(["hello"]);
    expect(splitText("   ")).toEqual([]);
  });

  test("every escaped part fits the limit, even when escaping grows it", () => {
    const parts = splitText("<&>".repeat(3000));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(escapeHtml(p).length).toBeLessThanOrEqual(TG_TEXT_MAX);
    expect(parts.join("")).toBe("<&>".repeat(3000));
  });

  test("breaks at a newline, else a space, in the second half of a part", () => {
    const line = "x".repeat(30);
    const parts = splitText(`${line}\n${line} ${"y".repeat(20)}`, 40);
    expect(parts).toEqual([line, line, "y".repeat(20)]);
  });

  test("never cuts a surrogate pair", () => {
    const parts = splitText("😀".repeat(5), 3);
    expect(parts).toEqual(["😀", "😀", "😀", "😀", "😀"]);
  });

  test("clipText keeps short captions and cuts long ones to the escaped limit", () => {
    expect(clipText("short")).toBe("short");
    const clipped = clipText("&".repeat(2000));
    expect(clipped.endsWith("…")).toBe(true);
    expect(escapeHtml(clipped).length).toBeLessThanOrEqual(TG_CAPTION_MAX);
  });
});
