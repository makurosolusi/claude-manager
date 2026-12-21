import { afterEach, describe, expect, test } from "bun:test";
import { createTgApi, isConflict, isDeadToken, isParseError } from "../src/telegram/telegram.api.ts";
import { clipText, escapeHtml, TG_CAPTION_MAX } from "../src/telegram/telegram.text.ts";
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

describe("createTgApi file", () => {
  const TOKEN = "123456:file-test-token"; // test-only
  let server: ReturnType<typeof Bun.serve> | undefined;
  const asked: string[] = [];
  afterEach(() => (server?.stop(true), (server = undefined), (asked.length = 0)));
  /** A file server like api.telegram.org/file: `/file/bot<token>/<path>`; "big" streams 64 bytes with no length header. */
  function serve(): string {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        asked.push(path);
        if (path === `/file/bot${TOKEN}/voice/file_1.oga`) return new Response(new Uint8Array([1, 2, 3]));
        if (path === `/file/bot${TOKEN}/voice/long.oga`) return new Response(new ReadableStream({ pull: (c) => (c.enqueue(new Uint8Array(32)), c.enqueue(new Uint8Array(32)), c.close()) }));
        if (path === `/file/bot${TOKEN}/voice/away.oga`) return Response.redirect(`http://127.0.0.1:1/bot${TOKEN}`, 302);
        return new Response(`no file at ${path}`, { status: 404 });
      },
    });
    return `http://127.0.0.1:${server.port}`;
  }

  test("downloads a file into memory", async () => {
    const bytes = await createTgApi(TOKEN, serve()).file!("voice/file_1.oga", 10);
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  test("refuses a path outside the allowed shape before any request", async () => {
    const api = createTgApi(TOKEN, serve());
    for (const bad of ["../secret", "voice/../../x", "a b", "voice?x=1", "", "x".repeat(201)]) {
      expect((await rejection(api.file!(bad, 10))).message).toBe("telegram file: refused an unexpected file path");
    }
    expect(asked).toEqual([]);
  });

  test("refuses a file over the cap, with or without a length header", async () => {
    const api = createTgApi(TOKEN, serve());
    expect((await rejection(api.file!("voice/file_1.oga", 2))).message).toBe("telegram file: larger than 2 bytes");
    expect((await rejection(api.file!("voice/long.oga", 40))).message).toBe("telegram file: larger than 40 bytes");
  });

  test("the token never appears in a failed download", async () => {
    const url = serve();
    const api = createTgApi(TOKEN, url);
    const errors = [await rejection(api.file!("voice/missing.oga", 10)), await rejection(api.file!("voice/away.oga", 10))];
    server!.stop(true);
    errors.push(await rejection(api.file!("voice/file_1.oga", 10)));
    expect(errors[0]!.message).toBe("telegram file: HTTP 404");
    for (const err of errors) {
      expect(err.message).toStartWith("telegram file: ");
      expect(err.message).not.toContain(TOKEN.split(":")[1]!);
      expect(err.cause).toBeUndefined();
    }
  });
});

describe("telegram text", () => {
  test("escapes the HTML parse-mode characters only", () => {
    expect(escapeHtml(`a<b>&c "d" 'e'`)).toBe(`a&lt;b&gt;&amp;c "d" 'e'`);
  });

  test("clipText keeps short captions and cuts long ones to the escaped limit", () => {
    expect(clipText("short")).toBe("short");
    const clipped = clipText("&".repeat(2000));
    expect(clipped.endsWith("…")).toBe(true);
    expect(escapeHtml(clipped).length).toBeLessThanOrEqual(TG_CAPTION_MAX);
  });
});
