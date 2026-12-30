import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { type HealthDeps, makeHealthModule } from "../src/server/health.api.ts";
import { goBackFromTerminal, updateFromTerminal } from "../src/update/update.back.terminal.ts";
import type { BackDeps } from "../src/update/update.back.ts";
import { type Health, type HealthCheckId, healthyAgain, readHealth } from "../src/update/update.health.ts";
import { type HelperDeps, runUpdateHelper } from "../src/update/update.helper.ts";
import { fileProgress, type UpdateRunState } from "../src/update/update.progress.ts";
import pkg from "../package.json" with { type: "json" };
import { useTempHome } from "./test.home.ts";

useTempHome();
const FROM = "3.35.0"; // test-only
const TO = "3.36.0"; // test-only

const health = (version: string, broken: HealthCheckId[] = []): Health => ({
  ok: broken.length === 0,
  version,
  checks: (["engine", "data", "page"] as const).map((id) => ({ id, ok: !broken.includes(id) })),
});

describe("healthyAgain", () => {
  test("what worked before must work; what was broken does not count; no route only when nothing better was known or going back; no answer never", () => {
    expect(healthyAgain(health(FROM), health(TO), TO)).toBe(true);
    expect(healthyAgain(health(FROM), health(TO, ["page"]), TO)).toBe(false);
    expect(healthyAgain(health(FROM, ["data"]), health(TO, ["data"]), TO)).toBe(true);
    expect(healthyAgain(health(FROM), "no-route", TO)).toBe(false);
    expect(healthyAgain(null, "no-route", TO)).toBe(true);
    expect(healthyAgain(health(FROM), "no-route", TO, true)).toBe(true);
    for (const before of [health(FROM), null]) expect(healthyAgain(before, null, TO, true)).toBe(false);
    expect(healthyAgain(health(FROM), health(FROM), TO)).toBe(false);
    expect(healthyAgain(null, health(TO, ["engine", "data"]), TO)).toBe(true);
    expect(healthyAgain(null, health(TO, ["page"]), TO)).toBe(false);
  });
});

describe("readHealth", () => {
  const read = async (res: () => Response | Promise<Response>) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: res });
    try {
      return await readHealth(`http://127.0.0.1:${server.port}`, 200);
    } finally {
      server.stop(true);
    }
  };
  test("an answer is read; an older version has no such route; everything else is no usable answer", async () => {
    expect(await read(() => Response.json(health(TO)))).toEqual(health(TO));
    expect(await read(() => new Response("no", { status: 404 }))).toBe("no-route");
    expect(await read(() => new Response("<html>"))).toBe("no-route");
    expect(await read(() => new Response("pair this device first", { status: 401 }))).toBe("no-route"); // bound to a network address
    for (const status of [403, 500, 503]) expect(await read(() => new Response("no", { status }))).toBeNull();
    for (const wrong of [{ run: null }, null, "no-such"]) expect(await read(() => Response.json(wrong))).toBeNull();
    expect(await read(() => new Promise<Response>(() => {}))).toBeNull();
    // The head comes, the rest never does.
    expect(await read(() => new Response(new ReadableStream({ start: (c) => c.enqueue("{") })))).toBeNull();
    expect(await readHealth("http://127.0.0.1:1", 200)).toBeNull();
  });
});

describe("GET /api/health", () => {
  const PORT = 5757; // test-only
  const HTML = '<html><script type="module" src="/assets/app/chunk-1.js"></script></html>';
  const ask = async (over: Partial<HealthDeps> = {}, host = `127.0.0.1:${PORT}`) => {
    const deps: HealthDeps = {
      hostVersion: async () => pkg.version,
      openTasks: () => {},
      fetch: async (url) => new Response(url.pathname.endsWith(".js") ? "run()" : HTML),
      ...over,
    };
    const req = new Request(`http://${host}/api/health`, { headers: { host } });
    const res = (await makeHealthModule(deps).read(openDb(), new URL(req.url), req, undefined as never, PORT))!;
    return { status: res.status, cache: res.headers.get("cache-control"), text: await res.text() };
  };

  test("answers the three checks, never cached", async () => {
    const res = await ask();
    expect(res.cache).toBe("no-store");
    expect(JSON.parse(res.text)).toEqual({ ok: true, version: pkg.version, checks: [{ id: "engine", ok: true }, { id: "data", ok: true }, { id: "page", ok: true }] });
  });

  test("a broken part says a fixed phrase, and nothing of the cause", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const res = await ask({
      hostVersion: async () => "0.0.1",
      openTasks: () => { throw new Error("/Users/someone/secret-project/data.db is locked"); },
      fetch: async (url) => (url.pathname.endsWith(".js") ? new Response("") : new Response(HTML)),
    });
    log.mockRestore();
    expect(JSON.parse(res.text).checks).toEqual([
      { id: "engine", ok: false, why: "the engine has another version" },
      { id: "data", ok: false, why: "the data could not be read" },
      { id: "page", ok: false, why: "the page's script did not load" },
    ]);
    expect(res.text).not.toContain("secret-project");
  });

  test("a caller from another device is refused", async () => {
    expect((await ask({}, `192.168.1.9:${PORT}`)).status).toBe(403);
  });
});

/** A fake system whose health answers come from `healths`, by the seconds passed since the swap. */
function fakes(healths: (swapped: boolean, seconds: number) => Health | null, over: Partial<HelperDeps> = {}) {
  let t = 0;
  let swapped = false;
  const calls: string[] = [];
  const deps: HelperDeps = {
    current: FROM,
    assertReady: async () => {},
    fetchTag: async () => `v${TO}`,
    install: async () => void (swapped = true),
    finish: async () => "work lost 0",
    restore: async () => void calls.push("restore"),
    liveAhead: async () => undefined,
    holdBack: (v) => void calls.push(`hold ${v}`),
    dropPrevious: () => void calls.push("drop"),
    answers: async () => true,
    health: async () => healths(swapped, t / 1000),
    restartService: async () => void calls.push("restart"),
    stopped: async () => false,
    resetFailed: async () => {},
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...over,
  };
  return { deps, calls, seconds: () => t / 1000 };
}

async function run(deps: HelperDeps) {
  let last = {} as UpdateRunState;
  const init: UpdateRunState = { phase: "starting", step: "", done: 0, total: null, from: FROM, to: null, pid: 1, supervised: true };
  const code = await runUpdateHelper(fileProgress("/unused", init, (_p, text) => void (last = JSON.parse(text))), { awaitDashboard: true }, deps);
  return { code, last };
}

describe("an update waits for health", () => {
  test("page broken for 60 s: rolled back, held back, the reason names the page", async () => {
    const f = fakes((swapped) => health(swapped ? TO : FROM, swapped ? ["page"] : []));
    const { code, last } = await run(f.deps);
    expect(code).toBe(1);
    expect(last).toMatchObject({ phase: "rolled-back", error: `${TO} started, but its page did not load` });
    expect(f.calls).toEqual(["restore", `hold ${TO}`]);
  });

  test("page ok after 20 s: done", async () => {
    const f = fakes((swapped, s) => health(swapped ? TO : FROM, swapped && s < 20 ? ["page"] : []));
    expect((await run(f.deps)).last.phase).toBe("done");
    expect(f.seconds()).toBe(20);
    expect(f.calls).toEqual(["drop"]);
  });

  test("data broken before and after: done", async () => {
    const f = fakes((swapped) => health(swapped ? TO : FROM, ["data"]));
    expect((await run(f.deps)).code).toBe(0);
  });

  test("a new version that answers 404 on health goes back when the old one had health, not when it had none", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("no", { status: 404 }) });
    const ask = () => readHealth(`http://127.0.0.1:${server.port}`);
    try {
      let swapped = false;
      const had = fakes(() => null, { install: async () => void (swapped = true), health: async () => (swapped ? await ask() : health(FROM)) });
      expect((await run(had.deps)).last).toMatchObject({ phase: "rolled-back", error: `${TO} started, but it did not say whether it works` });
      expect((await run(fakes(() => null, { health: ask }).deps)).last.phase).toBe("done");
    } finally {
      await server.stop(true);
    }
  });

  test("the old version cannot be put back: still held back", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const f = fakes((swapped) => health(swapped ? TO : FROM, swapped ? ["engine"] : []), { restore: async () => { throw new Error("disk full"); } });
    expect((await run(f.deps)).last.phase).toBe("failed");
    log.mockRestore();
    expect(f.calls).toEqual([`hold ${TO}`]);
  });
});

describe("in the terminal", () => {
  let lines: string[] = [];
  const spies: { mockRestore: () => void }[] = [];
  const listen = () => {
    lines = [];
    const keep = (...a: unknown[]) => void lines.push(a.join(" "));
    spies.push(spyOn(console, "error").mockImplementation(keep), spyOn(console, "log").mockImplementation(keep));
    spies.push(spyOn(process.stderr, "write").mockImplementation(() => true));
  };
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));
  const opts = { noLink: true, again: false };

  test("a dashboard started by hand is not waited for", async () => {
    listen();
    const f = fakes(() => health(TO, ["engine", "page"]), { answers: async () => false });
    expect(await updateFromTerminal(FROM, `v${TO}`, opts, f.deps, async () => null)).toBe(0);
    expect(f.seconds()).toBe(0);
    expect(f.calls).toEqual(["drop"]);
  });

  test("a service dashboard whose engine never answers: the old version is back, exit 1", async () => {
    listen();
    const f = fakes((swapped) => health(swapped ? TO : FROM, swapped ? ["engine"] : []));
    expect(await updateFromTerminal(FROM, `v${TO}`, opts, f.deps, async () => "http://127.0.0.1:1")).toBe(1);
    expect(f.calls).toEqual(["restore", `hold ${TO}`]);
    expect(lines).toContain(`${TO} did not work on this computer; you are back on ${FROM}`);
  });

  test("finishing fails: the old version is back", async () => {
    listen();
    const f = fakes(() => null, { finish: async () => { throw new Error("no"); } });
    expect(await updateFromTerminal(FROM, `v${TO}`, opts, f.deps, async () => null)).toBe(1);
    expect(f.calls).toEqual(["restore", `hold ${TO}`]);  });

  test("going back to a version that does not work: the newer one is put back", async () => {
    listen();
    const f = fakes(() => null);
    const back: Partial<BackDeps> = {
      ...f.deps,
      current: TO,
      previous: async () => ({ version: FROM, sha256: "x", keptAt: "", data: {} }),
      data: () => ({}),
      kept: async () => true,
      useKept: async () => {},
      leave: (v) => (f.calls.push(`leave ${v}`), () => void f.calls.push(`stay ${v}`)),
      answers: async () => false,
    };
    expect(await goBackFromTerminal(TO, { yes: true, noLink: true, ask: null }, back, async () => "http://127.0.0.1:1")).toBe(1);
    expect(f.calls).toEqual([`leave ${TO}`, "restore", `stay ${TO}`, "restart"]);
    expect(lines).toContain(`${FROM} did not work on this computer; you are back on ${TO}`);
  });
});
