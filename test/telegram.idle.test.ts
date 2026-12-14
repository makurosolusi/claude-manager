import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { extendTelegramIdle, TELEGRAM_CALL_TIMEOUT_MS, TELEGRAM_IDLE_S } from "../src/server/telegram.api.guard.ts";

// Bun cuts a request that stays quiet past its idle timeout (10 s by default, checked at runtime), shorter than the
// 15 s a Telegram route may wait on the host. The dashboard gives /api/telegram requests TELEGRAM_IDLE_S instead.
// Here the server's idle timeout is 1 s and the handler takes WAIT_MS, so the cut shows without a 10 s test.

const WAIT_MS = 4_000;
let server: Server<undefined> | undefined;
afterEach(() => server?.stop(true));

function start(): string {
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 1,
    async fetch(req, srv) {
      extendTelegramIdle(new URL(req.url).pathname, req, srv);
      await Bun.sleep(WAIT_MS);
      return new Response("done");
    },
  });
  return `http://127.0.0.1:${server.port}`;
}
const get = (url: string) => fetch(url).then((r) => r.text(), (e: Error) => `cut: ${e.message}`);

describe("Telegram routes outlast Bun's idle cut", () => {
  test("the idle allowance is longer than a Telegram host call", () => {
    expect(TELEGRAM_IDLE_S * 1000).toBeGreaterThan(TELEGRAM_CALL_TIMEOUT_MS);
  });

  test("a slow /api/telegram request is answered; any other path is cut", async () => {
    const base = start();
    const [tg, sub, other, lookalike] = await Promise.all([get(`${base}/api/telegram`), get(`${base}/api/telegram/token`), get(`${base}/api/tasks`), get(`${base}/api/telegramx`)]);
    expect([tg, sub]).toEqual(["done", "done"]);
    expect(other).toMatch(/^cut/);
    expect(lookalike).toMatch(/^cut/);
  }, WAIT_MS * 3);
});
