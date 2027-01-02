import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { relayTimeoutMs } from "../src/commands/hook.permission.ts";
import { APPROVAL_TIMEOUT_MIN } from "../src/config/config.managers.limits.ts";
import { SET_MODEL_ACK_MS, STOP_TASK_ACK_MS } from "../src/host/chat.process.ts";
import { HOST_CALL_TIMEOUT_MS, HOST_VERB_TIMEOUT_MS, HostCallError, HostDownError, hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { hostKeyPath, readHostKey } from "../src/host/host.key.ts";
import { connectPipe } from "../src/host/host.pipe.ts";
import { lineReader, MAX_LINE_BYTES } from "../src/host/host.socket.io.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { HostEvent, HostWireMessage, ManagerRecord } from "../src/host/host.types.ts";
import { expectMode, isWin, posixOnly, sockIn } from "./test.platform.ts";

const root = mkdtempSync(join(tmpdir(), "hs-"));
const stops: Array<() => void> = [];
afterAll(() => {
  for (const s of stops) s();
  rmSync(root, { recursive: true, force: true });
});

let n = 0;
function serve(handlers: HostHandlers) {
  const path = sockIn(join(root, `d${n++}`), "h.sock");
  const server = serveHost({ handlers, path, log: () => {} });
  stops.push(() => server.stop());
  return path;
}

const ping: HostHandlers["ping"] = () => ({ pid: 1, startedAt: "t", uptimeMs: 0, managers: 0, version: "x" });

/** Raw client: writes chunks as given, collects reply lines, reports close. */
async function raw(path: string) {
  const lines: HostWireMessage[] = [];
  let closed = false;
  let rest = Buffer.alloc(0);
  const flush = () => {
    const n = Math.max(0, sock.write(rest));
    rest = rest.subarray(n);
  };
  const read = lineReader((l) => lines.push(JSON.parse(l)), 4 * MAX_LINE_BYTES);
  const socket = { drain: () => flush(), data: (_s: unknown, d: Uint8Array) => void read(d), close: () => void (closed = true) };
  // The host's transport: a named pipe through node:net on Windows (host.pipe.ts), Bun's unix socket elsewhere.
  const sock: { write(d: Uint8Array | string): number; end(): void } = isWin ? await connectPipe(path, socket, readHostKey(hostKeyPath(path))!) : await Bun.connect({ unix: path, socket });
  const until = async (pred: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!pred() && Date.now() < end) await Bun.sleep(10);
    return pred();
  };
  /** Writes all of `buf`, continuing on drain (a plain write may take only part of it). */
  const writeAll = (buf: Buffer) => {
    rest = Buffer.concat([rest, buf]);
    flush();
  };
  return { sock, lines, until, writeAll, isClosed: () => closed };
}

describe("lineReader", () => {
  test("splits NDJSON across arbitrary chunk boundaries, including inside a UTF-8 character", () => {
    const got: string[] = [];
    const read = lineReader((l) => got.push(l));
    const bytes = Buffer.from('{"a":"é"}\n\n{"b":2}\n{"c"');
    for (let i = 0; i < bytes.length; i++) expect(read(bytes.subarray(i, i + 1))).toBe(true);
    expect(got).toEqual(['{"a":"é"}', '{"b":2}']);
    read(Buffer.from(":3}\n"));
    expect(got.at(-1)).toBe('{"c":3}');
  });

  test("reports an oversize unterminated line", () => {
    const read = lineReader(() => {}, 10);
    expect(read(Buffer.from("12345"))).toBe(true);
    expect(read(Buffer.from("678901"))).toBe(false);
  });
});

describe("serveHost", () => {
  test("socket is 0600 in a 0700 dir; requests split across writes get replies in order", async () => {
    const path = serve({ ping, list: () => ({ managers: [] }) });
    expectMode(path, 0o600);
    expectMode(join(path, ".."), 0o700);
    const c = await raw(path);
    c.sock.write('{"id":"1","verb":"pi');
    await Bun.sleep(20);
    c.sock.write('ng","args":{}}\n{"id":"2","verb":"list"}\n');
    expect(await c.until(() => c.lines.length >= 2)).toBe(true);
    expect(c.lines).toEqual([
      { type: "reply", id: "1", ok: true, result: { pid: 1, startedAt: "t", uptimeMs: 0, managers: 0, version: "x" } },
      { type: "reply", id: "2", ok: true, result: { managers: [] } },
    ]);
    c.sock.end();
  });

  test("malformed JSON, missing id, unknown verb and an unwired verb get error replies; the connection stays usable", async () => {
    const c = await raw(serve({ ping }));
    c.sock.write('{nope\n{"verb":"ping"}\n{"id":"a","verb":"pair"}\n{"id":"b","verb":"start","args":{"cwd":"/"}}\n{"id":"c","verb":"ping"}\n');
    expect(await c.until(() => c.lines.length >= 5)).toBe(true);
    const [bad, noId, unknown, unwired, ok] = c.lines as Extract<HostWireMessage, { type: "reply" }>[];
    expect(bad).toMatchObject({ id: null, ok: false, status: 400 });
    expect(bad!.ok === false && bad!.error).toContain("malformed JSON");
    expect(noId).toMatchObject({ id: null, ok: false, status: 400, error: "request needs a string id" });
    expect(unknown).toMatchObject({ id: "a", ok: false, status: 400, error: 'unknown verb "pair"' });
    expect(unwired).toMatchObject({ id: "b", ok: false, status: 501 });
    expect(ok).toMatchObject({ id: "c", ok: true });
    expect(c.isClosed()).toBe(false);
    c.sock.end();
  });

  test("an oversize line gets a 413 reply and the connection is closed", async () => {
    const c = await raw(serve({ ping }));
    const big = Buffer.alloc(MAX_LINE_BYTES + 10, "x");
    c.writeAll(big);
    expect(await c.until(() => c.isClosed(), 5000)).toBe(true);
    expect(c.lines[0]).toMatchObject({ type: "reply", ok: false, status: 413 });
  });

  test("a CliError with exit code 501, 412 or 429 keeps that status; other conflicts map to 409", async () => {
    const c = await raw(serve({
      ping,
      "workers.control": () => { throw new CliError("no live child", 501, "conflict"); },
      "workers.list": () => { throw new CliError("stale", 412, "conflict"); },
      list: () => { throw new CliError("busy", 1, "conflict"); },
      status: () => { throw new CliError("too many", 429, "conflict"); },
    }));
    c.sock.write('{"id":"1","verb":"workers.control","args":{}}\n{"id":"2","verb":"workers.list","args":{}}\n{"id":"3","verb":"list"}\n{"id":"4","verb":"status"}\n');
    expect(await c.until(() => c.lines.length >= 4)).toBe(true);
    expect(c.lines).toMatchObject([
      { id: "1", ok: false, status: 501 }, { id: "2", ok: false, status: 412 }, { id: "3", ok: false, status: 409 }, { id: "4", ok: false, status: 429 },
    ]);
    c.sock.end();
  });

  posixOnly("a Windows pipe leaves no file behind").test("a leftover socket file is replaced", () => {
    const dir = mkdtempSync(join(root, "stale-"));
    const path = join(dir, "h.sock");
    writeFileSync(path, "");
    const server = serveHost({ handlers: { ping }, path, log: () => {} });
    stops.push(() => server.stop());
    expect(statSync(path).isSocket()).toBe(true);
  });
});

describe("hostCall", () => {
  test("an answer and an event as long as the host may send arrive whole, in a call and in a subscription", async () => {
    const clip = "A".repeat(9 * MAX_LINE_BYTES); // 1,000 characters read out, as WAV in base64
    const path = serve({
      "voice.clip": async () => clip,
      subscribe: (_a, ctx) => { ctx.push({ type: "voice", id: "c1", text: clip, at: 1 } as HostEvent); return {} as never; },
    });
    expect((await hostCall<string>({ verb: "voice.clip", args: { id: "c1" } }, { path })).length).toBe(clip.length);
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    const stop = hostSubscribe("m1", (e) => resolve((e as { text: string }).text.length), { path, onError: reject });
    expect(await promise).toBe(clip.length);
    stop();
  });

  test("returns the result; a handler's CliError maps to its status", async () => {
    const path = serve({
      ping,
      stop: ({ managerId }) => {
        throw new CliError(`no manager ${managerId}`, 1, "not_found");
      },
    });
    expect((await hostCall<{ pid: number }>({ verb: "ping", args: {} }, { path })).pid).toBe(1);
    const err = await hostCall({ verb: "stop", args: { managerId: "m1" } }, { path }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostCallError);
    expect(err).toMatchObject({ status: 404, message: "no manager m1" });
  });

  test("host down: missing socket, dead socket file and timeout all throw HostDownError with the cause", async () => {
    const missing = await hostCall({ verb: "ping", args: {} }, { path: sockIn(root, "none.sock") }).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(HostDownError);
    expect((missing as Error).message).toContain("ENOENT");
    expect((missing as Error).cause).toBeDefined();

    const deadPath = join(root, "dead.sock");
    writeFileSync(deadPath, "");
    const dead = await hostCall({ verb: "ping", args: {} }, { path: deadPath }).catch((e: unknown) => e);
    expect(dead).toBeInstanceOf(HostDownError);

    const slow = serve({ ping: () => new Promise(() => {}) });
    const t0 = Date.now();
    const timeout = await hostCall({ verb: "ping", args: {} }, { path: slow, timeoutMs: 150 }).catch((e: unknown) => e);
    expect(timeout).toBeInstanceOf(HostDownError);
    expect((timeout as Error).message).toContain("within 150 ms");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("hostCall timeouts", () => {
  test("slow verbs get longer defaults than the plain call; an explicit timeoutMs wins", () => {
    expect(HOST_VERB_TIMEOUT_MS).toEqual({
      stop: 20_000, forget: 20_000, continue: 10_000, start: 10_000, recover: 10_000, send: 15_000, "workers.control": 25_000,
      takeBack: 15_000, // a turn being written, then Claude Code's answer to the cancel
      "approval.request": (APPROVAL_TIMEOUT_MIN + 1) * 60_000,
      mode: 30_000, "term.keyboard": 10_000, // mode = stop the old child + spawn the new one
      model: 10_000, "changes.undo": 60_000, // an undo snapshots a big tree twice
      "claude.update": 240_000, // the updater (180 s cap), then the host's and the other installs' version reads, each with a retry
      "claude.recheck": 60_000, // a version read and its retry, then the other installs' reads with theirs
      "claude.newest.undo": 60_000, // ends in the same recheck
      "tools.run": 610_000, "tools.test": 610_000, // a tool's longest `timeoutS`, or a whole test (600 s), plus a margin
      "telegram.photo": 100_000, // up to two 45 s uploads (sendPhoto, then the sendDocument retry)
      "telegram.video": 100_000, // a `browser record` clip, same upload path (974ce0f3)
      "telegram.nodes.link": 60_000, "telegram.nodes.unlink": 60_000, // one 30 s ssh call per remote, in parallel
      "tasks.proof.add": 150_000, // two files to copy, and ffmpeg on a video
      "questions.ask": 30_000, // up to four large pictures to re-encode
    });
    // The host waits SET_MODEL_ACK_MS for the set_model ack: its own error must reach us, not our timeout.
    expect(HOST_VERB_TIMEOUT_MS.model!).toBeGreaterThan(SET_MODEL_ACK_MS);
    expect(HOST_VERB_TIMEOUT_MS["grants.set"]).toBeUndefined();
    expect(HOST_VERB_TIMEOUT_MS.mode!).toBeGreaterThanOrEqual(HOST_VERB_TIMEOUT_MS.stop! + HOST_VERB_TIMEOUT_MS.start!);
    // The PTY hook passes its own timeout; any other caller must outlast the host's longest approval timeout.
    expect(HOST_VERB_TIMEOUT_MS["approval.request"]!).toBeGreaterThanOrEqual(relayTimeoutMs(APPROVAL_TIMEOUT_MIN));
    // A worker stop waits for the stop_task ack, then the fallback TaskStop turn (a send): never reported as "host down" first.
    expect(HOST_VERB_TIMEOUT_MS["workers.control"]!).toBeGreaterThan(STOP_TASK_ACK_MS + HOST_VERB_TIMEOUT_MS.send!);
    expect(HOST_VERB_TIMEOUT_MS.ping).toBeUndefined();
    expect(Math.min(...Object.values(HOST_VERB_TIMEOUT_MS) as number[])).toBeGreaterThan(HOST_CALL_TIMEOUT_MS);
  });

  test("hostCall reads the map: a stop outlives the plain default, ping and an override do not", async () => {
    const slow = serve({ ping: () => new Promise(() => {}), stop: () => new Promise(() => {}) });
    const real = globalThis.setTimeout;
    const asked: number[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => (asked.push(ms ?? 0), real(fn, ms))) as typeof setTimeout;
    try {
      const calls = [
        hostCall({ verb: "stop", args: { managerId: "m1" } }, { path: slow }),
        hostCall({ verb: "ping", args: {} }, { path: slow }),
        hostCall({ verb: "stop", args: { managerId: "m1" } }, { path: slow, timeoutMs: 100 }),
      ].map((p) => p.catch((e: unknown) => e));
      await calls[2];
      for (const ms of [HOST_VERB_TIMEOUT_MS.stop!, HOST_CALL_TIMEOUT_MS, 100]) expect(asked).toContain(ms);
    } finally {
      globalThis.setTimeout = real;
    }
  });
});

describe("hostSubscribe", () => {
  test("receives pushed events; unsubscribing runs the server's close handler", async () => {
    let closedOnServer = false;
    const manager = { id: "m1" } as ManagerRecord;
    const path = serve({
      subscribe: ({ managerId }, ctx) => {
        ctx.onClose(() => (closedOnServer = true));
        setTimeout(() => {
          ctx.push({ type: "snapshot", managerId, events: [] });
          ctx.push({ type: "status", managerId, status: "working", manager });
        }, 10);
        return { subscribed: true };
      },
    });
    const got: HostEvent[] = [];
    const errors: Error[] = [];
    const unsubscribe = hostSubscribe("m1", (e) => got.push(e), { path, onError: (e) => errors.push(e) });
    const end = Date.now() + 3000;
    while (got.length < 2 && Date.now() < end) await Bun.sleep(10);
    expect(got.map((e) => e.type)).toEqual(["snapshot", "status"]);
    expect(errors).toEqual([]);
    unsubscribe();
    while (!closedOnServer && Date.now() < end) await Bun.sleep(10);
    expect(closedOnServer).toBe(true);
  });

  test("`quiet` is sent only when it is set", async () => {
    const asked: object[] = [];
    const path = serve({ subscribe: (args) => (asked.push(args), { subscribed: true }) });
    const end = Date.now() + 3000;
    for (const [i, opts] of [{}, { quiet: false }, { quiet: true }].entries()) {
      const stop = hostSubscribe("m1", () => {}, { path, ...opts });
      while (asked.length <= i && Date.now() < end) await Bun.sleep(5);
      stop();
    }
    expect(asked).toEqual([{ managerId: "m1" }, { managerId: "m1" }, { managerId: "m1", quiet: true }]);
  });

  test("a host that is down reports HostDownError to onError", async () => {
    const errors: Error[] = [];
    hostSubscribe("m1", () => {}, { path: sockIn(root, "none2.sock"), onError: (e) => errors.push(e) });
    const end = Date.now() + 3000;
    while (!errors.length && Date.now() < end) await Bun.sleep(10);
    expect(errors[0]).toBeInstanceOf(HostDownError);
  });
});
