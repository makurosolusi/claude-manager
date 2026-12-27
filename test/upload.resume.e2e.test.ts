// T-2047 end to end: the page's uploadInParts against the real workspace API, with a TCP proxy between them that cuts, holds
// or slows the link (docs/plans/upload-resume-t2047.md). Only the request itself is swapped: fetch for XHR.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { stagingDir } from "../src/server/workspace.upload.ts";
import { resetPartSize, uploadId, uploadInParts, STALL_MS, type Part, type PartsDeps } from "../src/web/lib/upload.parts.ts";
import { BuildWatch } from "../src/web/lib/build.watch.ts";
import { uploadsBusy, whileUploading } from "../src/web/lib/uploads.busy.ts";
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
/** The page tries for ever, so a broken send would too: the test gives up here, before bun's own timeout. */
const GIVE_UP = 3000;

const cleanups: (() => void)[] = [];
beforeEach(resetPartSize);
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

/** The real upload API on a free port; `restart` is a new process as the page sees it: other port behind the link, new token. */
function dashboard(db: never) {
  let server: ReturnType<typeof Bun.serve>;
  const state = { token: "", port: 0, restart };
  function restart() {
    server?.stop(true);
    const token = (state.token = crypto.randomUUID());
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, s) => workspaceModule.write(req, db, new URL(req.url).pathname, { readOnly: false, token }, s.port!),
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
  /** Runs at each refused connection, with how many there were. */
  onRefused?: (n: number) => void;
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
    if (seen.down > 0) {
      seen.down--;
      seen.refused++;
      client.destroy();
      return void f.onRefused?.(seen.refused);
    }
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

interface Sent {
  offset: number;
  length: number;
  /** Absent when the request got no answer. */
  status?: number;
  received?: number;
}

/** `partMs`: how long each part seems to take to the page, which sizes the next one by it. */
function page(dash: ReturnType<typeof dashboard>, port: number, target: UploadTarget = { chat: true }, partMs = 0) {
  const log = { sent: [] as Sent[], progress: [] as number[], waiting: [] as boolean[], waits: [] as number[], renewals: 0, timers: 0, wakes: 0 };
  const stop = new AbortController();
  let clock = 0;
  const deps: PartsDeps = {
    send: async ({ url, token, body, signal, onProgress }: Part) => {
      const sent: Sent = { offset: Number(new URL(url, "http://x").searchParams.get("offset")), length: body.byteLength };
      log.sent.push(sent);
      // The dashboard takes its own address as Origin; a real tunnel keeps Host and Origin equal, which needs the access gate.
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: "POST", headers: { origin: `http://127.0.0.1:${dash.port}`, "x-cm-token": token, "content-type": "image/png" }, body, signal, keepalive: false });
      const text = await res.text();
      sent.status = res.status;
      sent.received = (JSON.parse(text) as { received?: number }).received;
      clock += partMs;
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
    now: () => clock,
  };
  const query = `${uploadQuery(target, "cat.png")}&upload=${uploadId()}`;
  const start = async () => {
    const limit = setTimeout(() => stop.abort(new Error(`test: no end after ${GIVE_UP} ms, last request ${JSON.stringify(log.sent.at(-1))}`)), GIVE_UP);
    try {
      return await uploadInParts(
        { file: new Blob([PICTURE]), token: dash.token, signal: stop.signal, url: (offset) => `/api/workspace/upload?${query}&offset=${offset}&size=${PICTURE.length}`, onProgress: (p) => log.progress.push(p), onWaiting: (w) => log.waiting.push(w) },
        deps,
      );
    } finally {
      clearTimeout(limit);
    }
  };
  cleanups.push(() => stop.abort()); // one part is on the way at a time for the whole page: a left-over upload would block the next test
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
/** Every request starts where the server's last answer left off, so no byte it has ever goes again. */
function expectOnlyMissingBytes(sent: Sent[]) {
  let have = 0;
  for (const s of sent) {
    expect(s.offset).toBe(have);
    if (s.status === 200) expect((have = s.received!)).toBe(s.offset + s.length);
    if (s.status === 201) have += s.length;
  }
  expect(have).toBe(PICTURE.length);
}
/** The requests that carried no byte to the server: cut, held or refused. */
const lost = (sent: Sent[]) => sent.filter((s) => s.status === undefined);

test("the page reloads for a new version only after the upload has ended", async () => {
  let reloads = 0;
  let build = "1";
  const watch = new BuildWatch({ fetchBuild: async () => build, hidden: () => true, editing: () => false, uploadsBusy, now: Date.now, wait: Bun.sleep, storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, hash: () => "", scrollY: () => 0, reload: () => { reloads++; } });
  let finish = () => {};
  const upload = whileUploading(new Promise<void>((r) => { finish = r; }));
  try {
    await watch.check();
    build = "2";
    await watch.check();
    expect(watch.trySafe()).toBe(false);
    expect(reloads).toBe(0);
  } finally {
    finish();
    await upload;
  }
  expect(watch.trySafe()).toBe(true);
  expect(reloads).toBe(1);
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
    expectOnlyMissingBytes(p.log.sent);
    expect(lost(p.log.sent)).toHaveLength(4);
    expect(lost(p.log.sent)[0]!.offset).toBeGreaterThan(0);
    expect(p.log.waits).toEqual([1000, 2000, 4000, 8000]); // 1 cut + 3 refused: 15 s of real waiting
    expect(p.log.waiting).toEqual([true, false]);
  });

  test("a connection that is taken and never answered is given up after STALL_MS and tried again, smaller", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { hold: 3 });
    const p = page(dash, l.port);
    const { id } = await p.start();
    expect(l.seen.held).toBe(1);
    expectOnlyMissingBytes(p.log.sent);
    const [held] = lost(p.log.sent);
    const again = p.log.sent[p.log.sent.indexOf(held!) + 1]!;
    expect([again.offset, again.length]).toEqual([held!.offset, held!.length / 2]);
    expect(p.log.waiting).toEqual([true, false]);
    expectOneWholePicture(id!);
  });

  test("the dashboard restarts halfway: the new token is read once and the upload goes on", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { cutAfter: 220 * KB, onCut: () => dash.restart() });
    const p = page(dash, l.port);
    const { id } = await p.start();
    expect(l.seen.cuts).toBe(1);
    expect(p.log.sent.filter((s) => s.status === 403)).toHaveLength(1);
    expect(p.log.renewals).toBe(1);
    expectOnlyMissingBytes(p.log.sent);
    expectOneWholePicture(id!);
  });

  test("a slow link: parts get small, it finishes and progress never goes down", async () => {
    const dash = dashboard(undefined as never);
    const l = await link(() => dash.port, { slowMs: 4 }); // about 2 MB/s; 20 KB/s would take 22 s here
    const p = page(dash, l.port, { chat: true }, 4000); // and each answer looks 4 s late to the page
    const { id } = await p.start();
    expectRising(p.log.progress);
    expect(p.log.progress.length).toBeGreaterThanOrEqual(20);
    expect(p.log.sent.slice(0, 3).map((s) => s.length)).toEqual([16 * KB, 8 * KB, 8 * KB]);
    expectOnlyMissingBytes(p.log.sent);
    expectOneWholePicture(id!);
  });

  test("removed while the link is down: the tries stop, nothing is left waiting and no picture is staged", async () => {
    const dash = dashboard(undefined as never);
    let twice = () => {};
    const refusedTwice = new Promise<string>((r) => { twice = () => r("refused twice"); });
    const l = await link(() => dash.port, { cutAfter: 220 * KB, downFor: 1e9, onRefused: (n) => { if (n === 2) twice(); } });
    const p = page(dash, l.port);
    const done = p.start().then(() => "finished", () => "stopped");
    expect(await Promise.race([refusedTwice, done])).toBe("refused twice");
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
    expectOnlyMissingBytes(p.log.sent);
    expect(path).toBe("cat.png");
    expect(readdirSync(cwd).filter((f) => f.startsWith("cat"))).toEqual(["cat.png"]);
    expect(bytesOf(join(cwd, "cat.png")).equals(Buffer.from(PICTURE))).toBe(true);
  });
});
