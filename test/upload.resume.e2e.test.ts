// T-2047 end to end: the page's uploadInParts against the real workspace API, with a TCP proxy between them that cuts, holds
// or slows the link (docs/plans/upload-resume-t2047.md). Only the request itself is swapped: fetch for XHR.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { stagingDir } from "../src/server/workspace.upload.ts";
import { uploadId, uploadInParts, PART_BYTES, STALL_MS, type Part, type PartsDeps } from "../src/web/lib/upload.parts.ts";
import { BuildWatch } from "../src/web/lib/build.watch.ts";
import { whileUploading } from "../src/web/lib/uploads.busy.ts";
import { uploadQuery, type UploadTarget } from "../src/web/lib/workspace.attach.ts";
import { makeProject } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const KB = 1024;
const PICTURE = new Uint8Array(440 * KB).map((_, i) => (i * 31 + (i >> 8)) % 251);
PICTURE.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The test's stand-ins for the two waits: a stalled request (STALL_MS) and a pause between tries. */
const STALL = 250;
const PAUSE = 5;

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

/** The real upload API on a free port; `restart` is a new process as the page sees it: other port behind the link, new token. */
function dashboard(db: never) {
  let server: ReturnType<typeof Bun.serve>;
  const state = { token: "", port: 0, requests: 0, restart };
  function restart() {
    server?.stop(true);
    const token = (state.token = crypto.randomUUID());
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, s) => {
        state.requests++;
        return workspaceModule.write(req, db, new URL(req.url).pathname, { readOnly: false, token }, s.port!);
      },
    });
    state.port = server.port!;
  }
  restart();
  cleanups.push(() => server.stop(true));
  return state;
}

interface Faults {
  /** Cut the link once this many request bytes went through. */
  cutAfter?: number;
  /** Connections refused after the cut before the link is back. */
  downFor?: number;
  /** Runs at the moment of the cut. */
  onCut?: () => void;
  /** This connection (1 = first) is taken and never answered. */
  hold?: number;
  /** Request bytes go through in 8 KB pieces, this many ms apart. */
  slowMs?: number;
}

async function link(upstream: () => number, f: Faults = {}) {
  const seen = { cuts: 0, refused: 0, held: 0, connections: 0, forwarded: 0, down: 0 };
  const open = new Set<Socket>();
  const proxy = createServer((client) => {
    const n = ++seen.connections;
    open.add(client);
    client.on("error", () => {});
    if (seen.down > 0) { seen.down--; seen.refused++; return void client.destroy(); }
    if (f.hold === n) { seen.held++; return void client.resume(); }
    const server = connect(upstream(), "127.0.0.1");
    open.add(server);
    server.on("error", () => client.destroy());
    client.on("close", () => server.destroy());
    server.pipe(client);
    let queue = Promise.resolve();
    client.on("data", (chunk: Buffer) => {
      queue = queue.then(async () => {
        for (let at = 0; at < chunk.length; at += 8 * KB) {
          const piece = chunk.subarray(at, at + 8 * KB);
          if (server.destroyed) return;
          if (f.cutAfter !== undefined && seen.cuts === 0 && seen.forwarded + piece.length > f.cutAfter) {
            seen.cuts++;
            seen.down = f.downFor ?? 0;
            client.destroy();
            server.destroy();
            f.onCut?.();
            return;
          }
          seen.forwarded += piece.length;
          server.write(piece);
          if (f.slowMs) await Bun.sleep(f.slowMs); // the link's speed, not a wait for a result
        }
      });
    });
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  cleanups.push(() => { for (const s of open) s.destroy(); proxy.close(); });
  return { seen, port: (proxy.address() as AddressInfo).port };
}

function page(dash: ReturnType<typeof dashboard>, port: number, target: UploadTarget = { chat: true }) {
  const log = { offsets: [] as number[], progress: [] as number[], waiting: [] as boolean[], waits: [] as number[], statuses: [] as number[], renewals: 0, timers: 0, wakes: 0 };
  const stop = new AbortController();
  const deps: PartsDeps = {
    send: async ({ url, token, body, signal, onProgress }: Part) => {
      log.offsets.push(Number(new URL(url, "http://x").searchParams.get("offset")));
      // The dashboard takes its own address as Origin; a real tunnel keeps Host and Origin equal, which needs the access gate.
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: "POST", headers: { origin: `http://127.0.0.1:${dash.port}`, "x-cm-token": token, "content-type": "image/png" }, body, signal, keepalive: false });
      const text = await res.text();
      log.statuses.push(res.status);
      onProgress(body.byteLength);
      return { status: res.status, body: text };
    },
    later: (fn, ms) => {
      if (ms !== STALL_MS) log.waits.push(ms);
      log.timers++;
      let live = true;
      const end = () => { if (live) { live = false; log.timers--; } };
      const timer = setTimeout(() => { end(); fn(); }, ms === STALL_MS ? STALL : PAUSE);
      return () => { clearTimeout(timer); end(); };
    },
    wake: () => { log.wakes++; return () => { log.wakes--; }; },
    renew: async () => { log.renewals++; return dash.token; },
  };
  const name = "cat.png";
  const query = `${uploadQuery(target, name)}&upload=${uploadId()}`;
  const start = () => uploadInParts(
    { file: new Blob([PICTURE]), token: dash.token, signal: stop.signal, url: (offset) => `/api/workspace/upload?${query}&offset=${offset}&size=${PICTURE.length}`, onProgress: (p) => log.progress.push(p), onWaiting: (w) => log.waiting.push(w) },
    deps,
  );
  return { log, stop, start };
}

const staged = () => (existsSync(stagingDir()) ? readdirSync(stagingDir()).sort() : []);
const bytesOf = (path: string) => Buffer.from(readFileSync(path));
function expectOneWholePicture(id: string) {
  expect(staged()).toEqual([id, `${id}.name`].sort()); // one picture, no second copy, no .part left
  expect(bytesOf(join(stagingDir(), id)).equals(Buffer.from(PICTURE))).toBe(true);
}
function expectRising(progress: number[]) {
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.at(-1)).toBe(100);
}

// Known bug, seen in the browser run: after a dashboard restart the page reloads itself for the new version while a file is
// still going up, and the upload is gone. Drop `.failing` once BuildWatch holds the reload.
test.failing("the page does not reload itself while a file is still uploading", async () => {
  let reloads = 0;
  let build = "1";
  const watch = new BuildWatch({ fetchBuild: async () => build, hidden: () => true, editing: () => false, now: Date.now, storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, hash: () => "", scrollY: () => 0, reload: () => { reloads++; } });
  let finish = () => {};
  const upload = whileUploading(new Promise<void>((r) => { finish = r; }));
  try {
    await watch.check();
    build = "2";
    await watch.check();
    expect(reloads).toBe(0);
  } finally {
    finish();
    await upload;
  }
});

describe("an upload over a bad link", () => {
  test("cut in the middle and back a few tries later: finishes, only the missing part again", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { cutAfter: 220 * KB, downFor: 3 });
    const p = page(dash, l.port);
    const { id } = await p.start();
    expect([l.seen.cuts, l.seen.refused]).toEqual([1, 3]);
    expectOneWholePicture(id!);
    expectRising(p.log.progress);
    expect(p.log.waits).toEqual([1000, 2000, 4000, 8000]); // 1 cut + 3 refused: 15 s of real waiting
    expect(p.log.waiting).toEqual([true, false]);
    expect(p.log.offsets.filter((o) => o === 0)).toHaveLength(1);
  });

  test("a connection that is taken and never answered is given up after STALL_MS and tried again", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { hold: 3 });
    const p = page(dash, l.port);
    const { id } = await p.start();
    expect(l.seen.held).toBe(1);
    expect(p.log.offsets.filter((o) => o === 2 * PART_BYTES)).toHaveLength(2);
    expect(p.log.waiting).toEqual([true, false]);
    expectOneWholePicture(id!);
  });

  test("the dashboard restarts halfway: the new token is read once and the upload goes on", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { cutAfter: 220 * KB, onCut: () => dash.restart() });
    const p = page(dash, l.port);
    const { id } = await p.start();
    expect(l.seen.cuts).toBe(1);
    expect(p.log.statuses).toContain(403);
    expect(p.log.renewals).toBe(1);
    expect(p.log.offsets.filter((o) => o === 0)).toHaveLength(1);
    expectOneWholePicture(id!);
  });

  test("a slow link: finishes and progress never goes down", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { slowMs: 4 }); // about 2 MB/s; 20 KB/s would take 22 s here
    const p = page(dash, l.port);
    const { id } = await p.start();
    expectRising(p.log.progress);
    expect(p.log.progress.length).toBeGreaterThanOrEqual(6);
    expectOneWholePicture(id!);
  });

  test("removed while the link is down: the tries stop, nothing is left waiting and no picture is staged", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { cutAfter: 220 * KB, downFor: 1e9 });
    const p = page(dash, l.port);
    const done = p.start().then(() => "finished", () => "stopped");
    while (l.seen.refused < 2) await new Promise((r) => setImmediate(r));
    p.stop.abort();
    expect(await done).toBe("stopped");
    expect([p.log.timers, p.log.wakes]).toEqual([0, 0]); // no try is scheduled any more
    expect(l.seen.cuts).toBe(1);
    expect(staged().every((f) => f.endsWith(".part"))).toBe(true);
  });

  test("a file dropped into a project folder, link cut: one file, bytes equal", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const dash = dashboard(db as never);
    const l = await link(() => dash.port, { cutAfter: 220 * KB, downFor: 2 });
    const p = page(dash, l.port, { rootId: cwd, dir: "" });
    const { path } = await p.start();
    expect(l.seen.cuts).toBe(1);
    expect(path).toBe("cat.png");
    expect(readdirSync(cwd).filter((f) => f.startsWith("cat"))).toEqual(["cat.png"]);
    expect(bytesOf(join(cwd, "cat.png")).equals(Buffer.from(PICTURE))).toBe(true);
  });
});
