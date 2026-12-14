import { afterEach, beforeEach, expect, test } from "bun:test";
import { OUTAGE_NOTICE_MS, PROBE_EVERY_MS, REPROBE_MS, startRemotesSupervisor, type ProbeResult, type RemotesSupervisorDeps, type SupervisedRow, type TunnelChild } from "../src/nodes/remotes.supervisor.ts";
import { TICK_MS, WAKE_GAP_MS } from "../src/nodes/nodes.supervisor.stream.ts";

// The supervisor driving a port forward (a row with remoteHost): argv, the listening verdict, a busy port, wake jitter and its own notice.
let nextPid = 500;
class Fake implements TunnelChild {
  pid = nextPid++;
  signals: string[] = [];
  private se!: ReadableStreamDefaultController<Uint8Array>;
  stderr = new ReadableStream<Uint8Array>({ start: (c) => { this.se = c; } });
  private end!: (n: number) => void;
  exited = new Promise<number>((r) => { this.end = r; });
  constructor(public argv: string[]) {}
  kill(sig: NodeJS.Signals = "SIGTERM") { this.signals.push(sig); }
  exit(code: number, err = "") {
    if (err) this.se.enqueue(new TextEncoder().encode(err));
    this.se.close();
    this.end(code);
  }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 5));
let clock: number, timers: { at: number; fn: () => void; dead: boolean; ms: number }[], kids: Fake[], rows: SupervisedRow[], probeResult: ProbeResult;
let notices: string[], withdrawn: string[], suggestCalls: number[], sup: ReturnType<typeof startRemotesSupervisor>;
const fwd = (over: Partial<SupervisedRow> = {}): SupervisedRow => ({ name: "r1:3000", alias: "a1", localPort: 3000, remotePort: 5432, remoteHost: "db.internal", tunnelOn: true, pid: null, localhostNames: false, label: null, ...over });

function start(extra: Partial<RemotesSupervisorDeps> = {}) {
  sup = startRemotesSupervisor({
    rows: () => rows, savePid: () => {}, onChange: () => {},
    notice: (code, m) => void notices.push(`${code}: ${m}`), withdraw: (code) => void withdrawn.push(code),
    spawn: (argv) => { const k = new Fake(argv); kids.push(k); return k; },
    probe: async () => probeResult, killOrphan: () => {}, now: () => clock, random: () => 0.5, log: () => {},
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false, ms }; timers.push(t); return () => { t.dead = true; }; },
    noticeCode: "remotes.forwards.down", what: "Port forward",
    suggest: async (p) => { suggestCalls.push(p); return p + 1; },
    ...extra,
  });
}
beforeEach(() => { clock = 1_000_000; timers = []; kids = []; rows = [fwd()]; probeResult = { ok: true, latencyMs: 3, listening: true }; notices = []; withdrawn = []; suggestCalls = []; });
afterEach(() => sup.dispose());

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
const view = () => sup.views().find((v) => v.name === "r1:3000")!;

test("a forward spawns ssh -L with its remote host and reports the forward fields", async () => {
  start();
  const argv = kids[0]!.argv;
  expect(argv[argv.indexOf("-L") + 1]).toBe("127.0.0.1:3000:db.internal:5432");
  await advance(PROBE_EVERY_MS);
  expect(view()).toMatchObject({ state: "connected", remoteHost: "db.internal", listening: true, blocked: null, suggested: null, history: [3] });
});

test("nothing listening is reported only after two probes in a row, never fails the tunnel, and clears when it listens again", async () => {
  start();
  await advance(PROBE_EVERY_MS);
  probeResult = { ok: true, latencyMs: 3, listening: false };
  await advance(REPROBE_MS);
  expect(view()).toMatchObject({ state: "connected", listening: true, reason: null }); // one miss: no warning yet
  await advance(REPROBE_MS);
  expect(view()).toMatchObject({ state: "connected", listening: false });
  expect(view().reason).toContain("--host localhost");
  expect(kids).toHaveLength(1);
  probeResult = { ok: true, latencyMs: 3, listening: true };
  await advance(REPROBE_MS);
  expect(view()).toMatchObject({ listening: true, reason: null });
});

test("a single not-listening probe between listening ones never warns", async () => {
  start();
  await advance(PROBE_EVERY_MS);
  for (const listening of [false, true, false, true]) { probeResult = { ok: true, latencyMs: 3, listening }; await advance(REPROBE_MS); }
  expect(view().listening).toBe(true);
});

test("a busy local port is blocked: port-in-use, with a suggested port, and retries with backoff", async () => {
  start();
  kids[0]!.exit(255, "bind [127.0.0.1]:3000: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 3000\n");
  await flush();
  expect(view()).toMatchObject({ state: "reconnecting", blocked: "port-in-use", suggested: 3001 });
  expect(view().reason).toContain("local port 3000 is used by another program");
  expect(suggestCalls).toEqual([3000]);
  probeResult = { ok: true, latencyMs: 3, listening: true };
  await advance(10 * 60_000);
  expect(view()).toMatchObject({ state: "connected", blocked: null, suggested: null });
});

test("the exit reason is the last stderr line, not the first warning", async () => {
  start();
  kids[0]!.exit(255, `${"channel 2: open failed: connect failed\n".repeat(200)}Connection closed by remote host\n`);
  await flush();
  expect(view().reason).toContain("Connection closed by remote host");
});

test("an outage raises its own notice code, worded for forwards, and withdraws it", async () => {
  probeResult = { ok: false, error: "refused" };
  start();
  await advance(OUTAGE_NOTICE_MS + 60_000);
  expect(notices.at(-1)).toMatch(/^remotes\.forwards\.down: Port forward to r1:3000 has been down/);
  probeResult = { ok: true, latencyMs: 3, listening: true };
  await advance(10 * 60_000);
  expect(withdrawn).toContain("remotes.forwards.down");
  expect(withdrawn).not.toContain("remotes.down");
});

test("changing the remote host restarts that forward", async () => {
  start();
  await advance(PROBE_EVERY_MS);
  rows = [fwd({ remoteHost: "10.0.0.9" })];
  sup.kick();
  await advance(3_000); // the old ssh is awaited (bounded) before its replacement binds the port
  const argv = kids.at(-1)!.argv;
  expect(kids.length).toBe(2);
  expect(argv[argv.indexOf("-L") + 1]).toBe("127.0.0.1:3000:10.0.0.9:5432");
});

test("after a wake the reconnects are spread by the jitter", async () => {
  rows = [fwd(), fwd({ name: "r1:3001", localPort: 3001 })];
  start({ wakeJitterMs: 4_000, random: (() => { let i = 0; return () => [0.25, 0.75][i++ % 2]!; })() });
  await advance(PROBE_EVERY_MS);
  expect(kids).toHaveLength(2);
  clock += WAKE_GAP_MS + TICK_MS * 2; // the laptop slept: the next tick sees a wall-clock gap
  await advance(TICK_MS);
  expect(timers.filter((t) => t.ms === 1_000 || t.ms === 3_000).length).toBeGreaterThanOrEqual(2); // each forward waits its own random share of 4 s
  expect(kids.slice(0, 2).every((k) => k.signals.includes("SIGTERM"))).toBe(true);
  await advance(5_000);
  expect(kids.length).toBe(4);
});
