import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { TunnelView } from "../src/nodes/nodes.view.types.ts";
import { LABEL_RETRY_MS, labelAccepted, type CheckLabel, type RegisterLabel } from "../src/nodes/remotes.label.sync.ts";
import { addHostLabel } from "../src/nodes/remotes.names.ts";
import type { RemoteRow } from "../src/nodes/remotes.service.ts";
import { PROBE_EVERY_MS, REPROBE_MS, startRemotesSupervisor, type TunnelChild } from "../src/nodes/remotes.supervisor.ts";
import { allowlists, checkAccess } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { useTempHome } from "./test.home.ts";

// The laptop keeps each connected remote's <label>.localhost registered: checked over HTTP on every steady probe, `nodes label` over
// ssh on (re)connect and at most once per LABEL_RETRY_MS. Every supervisor here gets a fake checkLabel (never a real port).

useTempHome();

const flush = () => new Promise<void>((r) => setTimeout(r, 5));
let clock: number, timers: { at: number; fn: () => void; dead: boolean }[], rows: RemoteRow[], probeOk: boolean, changes: TunnelView[][];
let sup: ReturnType<typeof startRemotesSupervisor> | undefined;
const row = (over: Partial<RemoteRow> = {}): RemoteRow => ({ name: "r1", alias: "a1", localPort: 5858, remotePort: 5757, tunnelOn: true, pid: null, localhostNames: false, label: null, ...over });
const child = (): TunnelChild => ({ pid: 1, kill: () => {}, exited: new Promise<number>(() => {}), stderr: new ReadableStream() });

function start(checkLabel: CheckLabel, registerLabel: RegisterLabel, log: (l: string) => void = () => {}) {
  sup = startRemotesSupervisor({
    rows: () => rows, savePid: () => {}, onChange: (v) => void changes.push(v), notice: () => {}, withdraw: () => {}, killOrphan: () => {},
    spawn: child, probe: async () => (probeOk ? { ok: true, latencyMs: 5 } : { ok: false, error: "refused" }),
    now: () => clock, random: () => 0.5, log, checkLabel, registerLabel,
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
  });
}
beforeEach(() => { clock = 1_000_000; timers = []; rows = [row()]; probeOk = true; changes = []; });
afterEach(() => { sup?.dispose(); sup = undefined; });

async function advance(ms: number) {
  const target = clock + ms;
  for (;;) {
    const due = timers.filter((t) => !t.dead && t.at <= target).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    due.dead = true;
    clock = Math.max(clock, due.at);
    due.fn();
    await flush();
  }
  clock = target;
  await flush();
}
const view = () => sup!.views().find((v) => v.name === "r1")!;
const pushed = () => changes.at(-1)!.find((v) => v.name === "r1")!.label;
async function connected() { await advance(PROBE_EVERY_MS); expect(view().state).toBe("connected"); }
/** Two missed probes end the tunnel; it reconnects after the backoff. */
async function reconnect() {
  probeOk = false;
  await advance(REPROBE_MS * 2);
  expect(view().state).toBe("reconnecting");
  probeOk = true;
  await advance(60_000);
  expect(view().state).toBe("connected");
}
const ok = (label: string) => ({ label, ok: true, reason: null });
const no = (label: string, reason = "unknown nodes subcommand") => ({ label, ok: false, reason });

describe("label sync in the supervisor", () => {
  test("a row without a label: `nodes label` on connect; a failure keeps 127.0.0.1, success on the next connect pushes the name", async () => {
    const calls: string[] = [];
    const logs: string[] = [];
    let accept = false;
    start(async () => accept, async (name, alias) => {
      calls.push(`${name}@${alias}`);
      if (accept) rows = [row({ localhostNames: true, label: "r1" })]; // the real one stores it in nodes.db, which the next scan reads
      return accept ? ok("r1") : no("r1");
    }, (l) => void logs.push(l));
    await connected();
    await advance(REPROBE_MS * 2);
    expect(calls).toEqual(["r1@a1"]);
    expect(view().label).toBeNull();
    expect(logs).toContainEqual(expect.stringMatching(/^debug: r1: nodes label failed: unknown nodes subcommand/));
    accept = true;
    await reconnect();
    expect(calls).toEqual(["r1@a1", "r1@a1"]);
    expect([view().label, pushed()]).toEqual(["r1", "r1"]);
  });

  test("an accepted label is registered once per connect (idempotent), then only checked over HTTP", async () => {
    rows = [row({ localhostNames: true, label: "noc" })];
    let asked = 0;
    const checked: string[] = [];
    start(async (port, label) => { checked.push(`${label}:${port}`); return true; }, async () => { asked++; return ok("noc"); });
    await connected();
    await advance(LABEL_RETRY_MS * 2);
    expect(asked).toBe(1);
    expect(checked.length).toBe((LABEL_RETRY_MS * 2) / REPROBE_MS);
    expect(checked[0]).toBe("noc:5858");
    expect(view().label).toBe("noc");
  });

  test("regression: a remote upgraded while its tunnel stays up gets its label on a later probe, and the name is pushed", async () => {
    rows = [row({ label: "office" })]; // the first connect hit the old release: label stored, not accepted
    let upgraded = false;
    const calls: string[] = [];
    // test-only: the remote answers 403 "forbidden host" until `nodes label` ran on the upgraded release
    start(async () => upgraded && calls.length > 1, async (name) => {
      calls.push(name);
      if (upgraded) rows = [row({ label: "office", localhostNames: true })];
      return upgraded ? ok("office") : no("office");
    });
    await connected();
    expect(calls).toEqual(["r1"]);
    upgraded = true; // installed on the remote; the tunnel never dropped
    await advance(LABEL_RETRY_MS - REPROBE_MS);
    expect(calls).toEqual(["r1"]); // rate limit: not before LABEL_RETRY_MS after the last call
    await advance(REPROBE_MS);
    expect(calls).toEqual(["r1", "r1"]);
    expect([view().state, view().label, pushed()]).toEqual(["connected", "office", "office"]);
    await advance(LABEL_RETRY_MS * 2);
    expect(calls.length).toBe(2); // accepted now: checks only
  });

  test("a remote that never accepts labels costs one ssh per connect and per LABEL_RETRY_MS, not one per probe", async () => {
    rows = [row({ label: "old" })];
    let calls = 0;
    let checks = 0;
    start(async () => { checks++; return false; }, async () => { calls++; return no("old"); });
    await connected();
    await advance(LABEL_RETRY_MS * 3);
    expect(checks).toBe(1 + (LABEL_RETRY_MS * 3) / REPROBE_MS); // plus the check after the failed connect call
    expect(calls).toBe(1 + 3);
    expect(view().label).toBeNull();
  });

  test("a refused name falls back to 127.0.0.1 at once (inside the retry window) and stays hidden across scans and a failed re-register", async () => {
    rows = [row({ label: "noc", localhostNames: true })]; // nodes.db still says accepted
    let refused = false;
    let calls = 0;
    start(async () => !refused, async () => (++calls === 2 ? no("noc", "timed out") : ok("noc")));
    await connected();
    expect(view().label).toBe("noc");
    refused = true; // the remote lost the label minutes after the connect
    await advance(REPROBE_MS);
    expect([calls, view().label, pushed()]).toEqual([1, null, null]); // not due, hidden at once
    await advance(LABEL_RETRY_MS); // scans re-read the row; the due re-register fails
    expect([calls, view().label]).toEqual([2, null]);
    refused = false;
    await advance(REPROBE_MS);
    expect([calls, view().label, pushed()]).toEqual([2, "noc", "noc"]); // answers again: shown on the HTTP verdict, no ssh
  });

  test("a transient ssh failure on reconnect does not hide a name the remote still answers to", async () => {
    rows = [row({ label: "noc", localhostNames: true })];
    let calls = 0;
    start(async () => true, async () => {
      if (++calls === 1) return ok("noc");
      rows = [row({ label: "noc" })]; // the real registerLabel stores localhostNames=0 on a failure
      return no("noc", "ssh timed out");
    });
    await connected();
    await reconnect();
    expect(calls).toBe(2);
    expect([view().label, pushed()]).toEqual(["noc", "noc"]);
    await advance(REPROBE_MS * 4); // scans read localhostNames=0; the HTTP verdict wins
    expect([calls, view().label]).toEqual([2, "noc"]);
  });

  test("a check without an answer neither registers nor changes the label", async () => {
    rows = [row({ label: "noc", localhostNames: true })];
    let calls = 0;
    start(async () => null, async () => { calls++; return ok("noc"); });
    await connected();
    await advance(LABEL_RETRY_MS * 2);
    expect([calls, view().label]).toEqual([1, "noc"]);
  });

  test("a reconnect while `nodes label` is still running takes that call's result", async () => {
    rows = [row({ label: "noc" })];
    let finish!: () => void;
    let calls = 0;
    start(async () => false, () => { calls++; return new Promise((res) => { finish = () => res(ok("noc")); }); });
    await connected();
    await reconnect(); // the first call has not answered yet
    expect(calls).toBe(1);
    rows = [row({ label: "noc", localhostNames: true })];
    finish();
    await flush();
    expect([view().label, pushed()]).toEqual(["noc", "noc"]);
  });
});

const NO_DB = null as unknown as Database; // test-only: the guard answers before any route touches the db

describe("labelAccepted against a real dashboard Host guard (needs a local socket)", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req, srv) {
        const port = srv.port!;
        checkAccess(req, srv.requestIP(req)?.address ?? "", allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port), () => false);
        return handleRequest(req, NO_DB, port) ?? new Response("Not Found", { status: 404 });
      },
    });
  });
  afterAll(() => server.stop(true));

  test("a label the remote does not know is refused (403 forbidden host); once `nodes label` ran it is accepted", async () => {
    expect(await labelAccepted(server.port!, "office")).toBe(false);
    addHostLabel("office");
    expect(await labelAccepted(server.port!, "office")).toBe(true);
  });

  test("no answer is unknown, not refused", async () => {
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = closed.port!;
    closed.stop(true);
    expect(await labelAccepted(port, "office")).toBeNull();
  });
});
