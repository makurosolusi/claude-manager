import { afterEach, beforeEach, expect, test } from "bun:test";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { findVideo, resetVideo, videoState } from "../src/web/lib/video.widget.ts";
import { makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// After a page reload the widget finds the running video: the page's own GET must pass the server's read guard.

useTempHome();
// test-only values
const SESSION: WriteSession = { token: "k".repeat(64), readOnly: false };
const BASE = "http://127.0.0.1:4567";

let rig: Rig;
const savedDeps = browserApiDeps.deps;
const savedFetch = globalThis.fetch;

beforeEach(() => {
  rig = makeRig();
  const real = rig.deps.run;
  // No test may load a real site, and the fake has no viewport.
  rig.deps.run = async (argv, stdin) =>
    argv.includes("viewport") ? { code: 0, out: "", err: "" } : real(argv.map((a) => (a.startsWith("https://") ? "about:blank" : a)), stdin);
  browserApiDeps.deps = () => rig.deps;
  resetVideo();
  resetSession();
});
afterEach(() => {
  globalThis.fetch = savedFetch;
  browserApiDeps.deps = savedDeps;
  resetVideo();
  resetSession();
  rig.stop();
});

async function start(): Promise<string> {
  const started = await browserModule.write(
    new Request(`${BASE}/api/browser/video`, { method: "POST", headers: { origin: BASE, "x-cm-token": SESSION.token!, "content-type": "application/json" }, body: JSON.stringify({ site: "tiktok" }) }),
    undefined as never, "/api/browser/video", SESSION, 4567,
  );
  expect(started.status).toBe(200);
  return ((await started.json()) as { id: string }).id;
}

/** The page's requests, answered by the real routes with only the headers the page itself sends. */
function servePage(tokens: string[]): void {
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input === "/api/session") return Response.json({ ...SESSION, token: tokens.shift() ?? SESSION.token });
    const req = new Request(`${BASE}${input}`, init);
    return await browserModule.read(undefined as never, new URL(req.url), req, SESSION);
  }) as typeof fetch;
}

test("a reloaded page finds the video that still runs", async () => {
  const id = await start();
  servePage([]);
  await findVideo();

  expect(videoState()).toMatchObject({ id, site: "tiktok" });
});

test("a stale token is fetched again and the lookup retried once", async () => {
  const id = await start();
  servePage(["stale"]);
  await findVideo();

  expect(videoState()).toMatchObject({ id, site: "tiktok" });
});
