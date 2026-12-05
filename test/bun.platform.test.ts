// Platform spike: proves the Bun 1.4.x runtime facts the v0.6.0 managers rely on.
// Each describe block maps to one spike item (B1..B6). Real processes/sockets, short timeouts.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectMode, isWin, posixOnly } from "./test.platform.ts";

const BUN = process.execPath;
const root = mkdtempSync(join(tmpdir(), "bp-"));
chmodSync(root, 0o700);
const cleanups: Array<() => void> = [];
afterAll(() => {
  for (const c of cleanups) {
    try {
      c();
    } catch {
      // best-effort cleanup of children/servers
    }
  }
  rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pgidOf = (pid: number) =>
  Number(new TextDecoder().decode(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)]).stdout).trim());

async function script(name: string, body: string) {
  const p = join(root, name);
  await Bun.write(p, body);
  return p;
}

describe("B1 detached spawn survives parent exit", () => {
  test("Bun.spawn({detached:true}) + unref", async () => {
    const pidFile = join(root, "b1.pid");
    const parent = await script(
      "b1.parent.ts",
      `const c = Bun.spawn([${JSON.stringify(BUN)}, "-e", "setTimeout(() => {}, 30000)"], {
         detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
       c.unref();
       await Bun.write(${JSON.stringify(pidFile)}, String(c.pid));
       process.exit(0);`,
    );
    const p = Bun.spawn([BUN, parent], { stdout: "ignore", stderr: "inherit" });
    expect(await p.exited).toBe(0);
    const pid = Number(await Bun.file(pidFile).text());
    cleanups.push(() => alive(pid) && process.kill(pid, "SIGKILL"));
    try {
      expect(pid).toBeGreaterThan(1);
      expect(alive(pid)).toBe(true);
      if (!isWin) {
        // Process groups are Unix-only (`ps -o pgid` too); on Windows the survival above is the whole check.
        expect(pgidOf(pid)).not.toBe(pgidOf(process.pid));
        expect(pgidOf(pid)).toBe(pid); // detached => own session/group leader (setsid)
      }
    } finally {
      process.kill(pid, "SIGKILL");
    }
  });
});

// Windows hosts listen on a named pipe through node:net instead (host.pipe.ts): Bun.listen on AF_UNIX crashes Bun there.
posixOnly("the host uses a named pipe on Windows").describe("B2 unix domain socket via Bun.listen", () => {
  const dir = join(root, "sock");
  const path = join(dir, "s.sock");
  const handlers = (echo: boolean) => ({
    data(s: { write(d: string): number }, d: Uint8Array) {
      if (echo) s.write(new TextDecoder().decode(d));
    },
  });

  test("stale socket file blocks listen; removing it allows listen; mode 0600 in 0700 dir; NDJSON round-trip", async () => {
    Bun.spawnSync(["mkdir", "-m", "700", dir]);
    expectMode(dir, 0o700);

    // Create a real stale socket: a child listens, then is SIGKILLed (no unlink on exit).
    const child = await script(
      "b2.child.ts",
      `Bun.listen({ unix: ${JSON.stringify(path)}, socket: { data() {} } });
       console.log("ready");
       setTimeout(() => {}, 30000);`,
    );
    const cp = Bun.spawn([BUN, child], { stdout: "pipe", stderr: "ignore" });
    cleanups.push(() => cp.kill("SIGKILL"));
    const reader = cp.stdout.getReader();
    const first = await Promise.race([reader.read(), sleep(5000).then(() => null)]);
    expect(first && new TextDecoder().decode(first.value)).toContain("ready");
    cp.kill("SIGKILL");
    await cp.exited;
    reader.releaseLock();

    expect(existsSync(path)).toBe(true); // stale file left behind
    expect(() => Bun.listen({ unix: path, socket: handlers(false) })).toThrow();

    rmSync(path);
    const server = Bun.listen({ unix: path, socket: handlers(true) });
    cleanups.push(() => server.stop(true));
    chmodSync(path, 0o600);
    if (!isWin) expect(statSync(path).isSocket()).toBe(true); // Windows: stat of a socket fails with EACCES
    expectMode(path, 0o600);

    // Client side: buffer chunks and split on "\n" (NDJSON framing).
    const lines: string[] = [];
    let buf = "";
    let gotAll!: () => void;
    const done = new Promise<void>((r) => (gotAll = r));
    const client = await Bun.connect({
      unix: path,
      socket: {
        open(s) {
          s.write(`${JSON.stringify({ a: 1 })}\n${JSON.stringify({ b: "x" })}\n`);
        },
        data(_s, d) {
          buf += new TextDecoder().decode(d);
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            lines.push(buf.slice(0, i));
            buf = buf.slice(i + 1);
          }
          if (lines.length >= 2) gotAll();
        },
      },
    });
    await Promise.race([done, sleep(5000)]);
    client.end();
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ a: 1 }, { b: "x" }]);
  });
});

describe("B3 Bun.serve fetch + websocket + routes", () => {
  test("upgrade data, getBufferedAmount, custom close codes, routes + fetch coexist", async () => {
    let bufferedType = "";
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      routes: { "/ping": () => new Response("pong") },
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/ws") {
          const code = Number(url.searchParams.get("close") ?? 0);
          return srv.upgrade(req, { data: { code, tag: "t1" } })
            ? undefined
            : new Response("upgrade failed", { status: 400 });
        }
        return new Response("fallback", { status: 404 });
      },
      websocket: {
        open(ws: Bun.ServerWebSocket<{ code: number; tag: string }>) {
          bufferedType = typeof ws.getBufferedAmount();
          if (ws.data.code) ws.close(ws.data.code, `bye-${ws.data.code}`);
          else ws.send(JSON.stringify(ws.data));
        },
        message() {},
      },
    });
    cleanups.push(() => server.stop(true));
    const base = `127.0.0.1:${server.port}`;

    // routes and fetch coexist
    expect(await (await fetch(`http://${base}/ping`)).text()).toBe("pong");
    const other = await fetch(`http://${base}/nope`);
    expect(other.status).toBe(404);
    expect(await other.text()).toBe("fallback");

    const open = (q: string) =>
      new Promise<{ msg?: string; code?: number; reason?: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://${base}/ws${q}`);
        const t = setTimeout(() => reject(new Error("ws timeout")), 5000);
        let msg: string | undefined;
        ws.onmessage = (e) => {
          msg = String(e.data);
          ws.close();
        };
        ws.onerror = () => {};
        ws.onclose = (e) => {
          clearTimeout(t);
          resolve({ msg, code: e.code, reason: e.reason });
        };
      });

    const plain = await open("");
    expect(JSON.parse(plain.msg ?? "null")).toEqual({ code: 0, tag: "t1" }); // upgrade data -> ws.data
    expect(bufferedType).toBe("number"); // getBufferedAmount exists

    for (const code of [4401, 4403, 4408]) {
      const r = await open(`?close=${code}`);
      expect(r.code).toBe(code);
      expect(r.reason).toBe(`bye-${code}`);
    }
  });
});

describe("B4 spawn with stdin pipe", () => {
  test("write+flush NDJSON, read lines back, SIGINT terminates", async () => {
    const echo = await script(
      "b4.echo.ts",
      `for await (const c of Bun.stdin.stream()) process.stdout.write(c);`,
    );
    const proc = Bun.spawn([BUN, echo], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    cleanups.push(() => proc.kill("SIGKILL"));

    for (const o of [{ n: 1 }, { n: 2 }, { n: 3 }]) proc.stdin.write(`${JSON.stringify(o)}\n`);
    await proc.stdin.flush();

    const got: string[] = [];
    let buf = "";
    const reader = proc.stdout.getReader();
    const deadline = Date.now() + 5000;
    while (got.length < 3 && Date.now() < deadline) {
      const r = await Promise.race([reader.read(), sleep(2000).then(() => null)]);
      if (!r || r.done) break;
      buf += new TextDecoder().decode(r.value);
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        got.push(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    }
    expect(got.map((l) => JSON.parse(l))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);

    proc.kill("SIGINT");
    await Promise.race([proc.exited, sleep(5000)]);
    expect(proc.killed).toBe(true);
    expect(proc.signalCode).toBe("SIGINT");
    expect(proc.exitCode).not.toBe(0); // killed by signal: exitCode is null or 128+n, never a clean 0
  });
});

describe("B5 cookies in Bun.serve", () => {
  test("req.cookies read + response Set-Cookie HttpOnly SameSite=Strict", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      // quirk: `req.cookies` exists only on BunRequest (routes handlers), NOT in the plain `fetch` fallback
      routes: {
        "/c": (req) => {
          const seen = req.cookies.get("sid") ?? "none";
          req.cookies.set("session", "tok123", { httpOnly: true, sameSite: "strict", path: "/" });
          return new Response(seen);
        },
      },
      fetch: (req) => new Response(String((req as { cookies?: unknown }).cookies === undefined)),
    });
    cleanups.push(() => server.stop(true));
    expect(await (await fetch(`http://127.0.0.1:${server.port}/other`)).text()).toBe("true");
    const res = await fetch(`http://127.0.0.1:${server.port}/c`, { headers: { cookie: "sid=abc; other=1" } });
    expect(await res.text()).toBe("abc");
    const sc = res.headers.get("set-cookie") ?? "";
    expect(sc).toContain("session=tok123");
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Strict/i);
    expect(typeof Bun.CookieMap).toBe("function");
  });
});

describe("B6 PTY API (informational)", () => {
  // bun-types declares `Bun.spawn({ terminal })`, `proc.terminal` and a `Terminal` class
  // (bun.d.ts ~L8103-8269, L8877+), so a PTY API exists in 1.4.x. Not exercised here: the managers
  // spike only needs the answer; a real PTY run is platform-flaky in CI.
  test.todo("PTY via Bun.spawn({ terminal: { data } }) is available; exercise in the manager PTY wave");
  test("bun-types declares the terminal option", async () => {
    const dts = await Bun.file(join(import.meta.dir, "../node_modules/bun-types/bun.d.ts")).text();
    expect(dts).toContain("terminal?: TerminalOptions | Terminal");
  });
});
