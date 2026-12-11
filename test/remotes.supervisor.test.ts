import { afterEach, beforeEach, expect, test } from "bun:test";
import type { TunnelView } from "../src/nodes/nodes.view.types.ts";
import type { RemoteRow } from "../src/nodes/remotes.service.ts";
import {
  DOWN_NOTICE, isTunnelCommand, killOrphanTunnel, latencyMoved, OLD_EXIT_WAIT_MS, OUTAGE_NOTICE_MS, PROBE_EVERY_MS, REPROBE_MS, startRemotesSupervisor, TUNNEL_DEADLINE_MS, type ProbeResult, type RemotesSupervisorDeps, type TunnelChild,
} from "../src/nodes/remotes.supervisor.ts";
import { AUTH_RETRY_MS, TICK_MS, WAKE_GAP_MS } from "../src/nodes/nodes.supervisor.stream.ts";
import { LABEL_RETRY_MS } from "../src/nodes/remotes.label.sync.ts";

let nextPid = 100;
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
    try { this.se.close(); } catch { /* already closed by an earlier exit */ }
    this.end(code);
  }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 5));
let latency = 12;
let clock: number, timers: { at: number; fn: () => void; dead: boolean }[], kids: Fake[], rows: RemoteRow[], probeOk: boolean;
let pids: [string, number | null][], notices: string[], withdrawn: string[], changes: TunnelView[][], orphans: [number, number][], sup: ReturnType<typeof startRemotesSupervisor>;
const row = (over: Partial<RemoteRow> = {}): RemoteRow => ({ name: "r1", alias: "a1", localPort: 5858, remotePort: 5757, tunnelOn: true, pid: null, localhostNames: false, label: null, ...over });

function start(probe?: () => Promise<ProbeResult>, extra: Partial<RemotesSupervisorDeps> = {}) {
  sup = startRemotesSupervisor({
    rows: () => rows, savePid: (n, p) => void pids.push([n, p]), onChange: (v) => void changes.push(v),
    notice: (code, m) => void notices.push(`${code}: ${m}`), withdraw: (code) => void withdrawn.push(code),
    spawn: (argv) => { const k = new Fake(argv); kids.push(k); return k; },
    probe: probe ?? (async (): Promise<ProbeResult> => (probeOk ? { ok: true, latencyMs: latency } : { ok: false, error: "connection refused" })),
    killOrphan: (pid, port) => void orphans.push([pid, port]),
    now: () => clock, random: () => 0.5, log: () => {},
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
    ...extra,
  });
}
beforeEach(() => {
  clock = 1_000_000; latency = 12; timers = []; kids = []; rows = [row()]; probeOk = false; pids = []; notices = []; withdrawn = []; changes = []; orphans = [];
});
afterEach(() => sup.dispose());

/** Moves the fake clock forward, firing due timers in order. */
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
const view = (n = "r1") => sup.views().find((v) => v.name === n)!;
const last = () => kids[kids.length - 1]!;
async function connected() {
  probeOk = true;
  await advance(PROBE_EVERY_MS);
  expect(view().state).toBe("connected");
}

test("connecting → connected: spawns the tunnel argv, stores the pid, records latency", async () => {
  start();
  expect(view().state).toBe("connecting");
  expect(last().argv).toContain("127.0.0.1:5858:127.0.0.1:5757");
  expect(last().argv).toContain("ExitOnForwardFailure=yes");
  expect(pids).toEqual([["r1", last().pid]]);
  await advance(PROBE_EVERY_MS); // probe refused while ssh comes up: still connecting
  expect(view().state).toBe("connecting");
  await connected();
  expect(view()).toMatchObject({ reason: null, latencyMs: 12, outageSince: null, nextRetryAt: null });
  expect(changes.at(-1)!.find((v) => v.name === "r1")!.state).toBe("connected");
});

test("no answer within the deadline: reconnecting with a reason, a retry time and the ssh killed", async () => {
  start();
  const first = last();
  await advance(TUNNEL_DEADLINE_MS);
  expect(view()).toMatchObject({ state: "reconnecting", reason: "dashboard on a1 is not answering (is it running there?)", outageSince: 1_000_000 + TUNNEL_DEADLINE_MS });
  expect(view().nextRetryAt).toBe(clock + 5000);
  expect(first.signals).toEqual(["SIGTERM"]);
  expect(pids.at(-1)).toEqual(["r1", null]);
  await advance(5000);
  expect(kids.length).toBe(2);
  expect(view().state).toBe("reconnecting");
});

test("ssh auth failure retries on the fixed auth delay", async () => {
  start();
  last().exit(255, "user@a1: Permission denied (publickey).\n");
  await flush();
  expect(view()).toMatchObject({ state: "reconnecting", reason: "ssh authentication failed (is the key loaded?)", nextRetryAt: clock + AUTH_RETRY_MS });
});

test("a busy local port names the port", async () => {
  start();
  last().exit(255, "bind [127.0.0.1]:5858: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 5858\n");
  await flush();
  expect(view().reason).toBe("local port 5858 is used by another program");
});

test("connected: two missed re-probes in a row end the tunnel; one miss does not", async () => {
  start();
  await connected();
  probeOk = false;
  await advance(REPROBE_MS);
  expect(view().state).toBe("connected");
  await advance(REPROBE_MS);
  expect(view()).toMatchObject({ state: "reconnecting", reason: expect.stringContaining("dashboard on a1 is not answering") });
});

test("a short blip raises no notice; reconnecting clears the outage", async () => {
  start();
  await connected();
  last().exit(255, "Connection reset\n");
  await flush();
  expect(view().state).toBe("reconnecting");
  await advance(5000);
  await advance(PROBE_EVERY_MS);
  expect(view()).toMatchObject({ state: "connected", outageSince: null });
  expect(notices).toEqual([]);
});

test("an outage of 10 minutes turns down, raises the notice once, and withdraws it on reconnect", async () => {
  start();
  for (let t = 0; t < OUTAGE_NOTICE_MS + 4 * TICK_MS; t += TICK_MS) await advance(TICK_MS);
  expect(view().state).toBe("down");
  expect(notices).toEqual([`${DOWN_NOTICE}: Dashboard tunnel to r1 has been down for over 10 minutes; claude-manager keeps retrying.`]);
  for (let t = 0; t < 3 * TICK_MS; t += TICK_MS) await advance(TICK_MS);
  expect(notices.length).toBe(1);
  // the retry after the next backoff connects
  probeOk = true;
  for (let i = 0; i < 40 && view().state !== "connected"; i++) await advance(TICK_MS);
  expect(view().state).toBe("connected");
  expect(withdrawn).toEqual([DOWN_NOTICE]);
});

test("wake: every running tunnel reconnects at once with attempts reset", async () => {
  start();
  await advance(TUNNEL_DEADLINE_MS); // attempt 1 failed
  await advance(5000);
  await advance(TUNNEL_DEADLINE_MS); // attempt 2 failed: next delay 10 s
  expect(view().nextRetryAt).toBe(clock + 10_000);
  const before = kids.length;
  clock += WAKE_GAP_MS + 1; // the laptop slept
  await advance(TICK_MS);
  expect(kids.length).toBe(before + 1);
  expect(kids[before - 1]!.signals).toContain("SIGTERM");
  last().exit(255, "Connection closed\n");
  await flush();
  expect(view().nextRetryAt).toBe(clock + 5000); // attempts were reset: first backoff step again
});

test("tunnelOn off stops and kills; on again connects; a removed row is dropped", async () => {
  start();
  await connected();
  const k = last();
  rows = [row({ tunnelOn: false })];
  sup.kick();
  expect(view()).toMatchObject({ state: "stopped", reason: null });
  expect(k.signals).toEqual(["SIGTERM"]);
  rows = [row()];
  sup.kick();
  expect(view().state).toBe("connecting");
  expect(kids.length).toBe(2);
  rows = [];
  sup.kick();
  expect(sup.views()).toEqual([]);
  expect(last().signals).toEqual(["SIGTERM"]);
});

test("a changed port restarts the tunnel on the new one", async () => {
  start();
  await connected();
  rows = [row({ remotePort: 6000 })];
  sup.kick();
  expect(kids[0]!.signals).toEqual(["SIGTERM"]);
  expect(kids.length).toBe(1); // the old ssh still holds port 5858
  kids[0]!.exit(143);
  await flush();
  expect(last().argv).toContain("127.0.0.1:5858:127.0.0.1:6000");
  expect(view().state).toBe("connecting"); // the old ssh's exit is not read as a failure
});

test("dispose kills every tunnel at once (no grace) and withdraws its notice", async () => {
  rows = [row(), row({ name: "r2", localPort: 5859 })];
  start();
  expect(kids.length).toBe(2);
  sup.dispose();
  for (const k of kids) expect(k.signals).toEqual(["SIGTERM", "SIGKILL"]);
  sup.dispose(); // idempotent for afterEach
});

test("a pid left by an earlier host is checked and killed before connecting; a stopped one is not spawned", async () => {
  rows = [row({ pid: 4242 }), row({ name: "r2", localPort: 5859, tunnelOn: false, pid: 4343 })];
  start();
  expect(orphans).toEqual([[4242, 5858], [4343, 5859]]);
  expect(pids.slice(0, 2)).toEqual([["r1", null], ["r1", kids[0]!.pid]]);
  expect(kids.length).toBe(1);
  expect(view("r2").state).toBe("stopped");
});

test("a steady tunnel's re-probes push nothing; a real latency move pushes once", async () => {
  start();
  await connected();
  const pushes = changes.length;
  latency = 30; // +18 ms: noise
  await advance(REPROBE_MS);
  await advance(REPROBE_MS);
  expect(changes.length).toBe(pushes);
  expect(view().latencyMs).toBe(12);
  latency = 200;
  await advance(REPROBE_MS);
  expect(changes.length).toBe(pushes + 1);
  expect(view().latencyMs).toBe(200);
});

test("latencyMoved needs both 50 ms and 20 % of the shown value", () => {
  expect(latencyMoved(null, 5)).toBe(true);
  expect(latencyMoved(10, 40)).toBe(false); // 30 ms
  expect(latencyMoved(400, 460)).toBe(false); // 15 %
  expect(latencyMoved(100, 160)).toBe(true);
});

test("a restart waits for the old ssh to exit, at most OLD_EXIT_WAIT_MS", async () => {
  start();
  await connected();
  rows = [row({ remotePort: 6000 })];
  sup.kick();
  await advance(OLD_EXIT_WAIT_MS - 1);
  expect(kids.length).toBe(1);
  await advance(1); // the old one never exited: spawn anyway
  expect(kids.length).toBe(2);
});

test("a rename on the same port waits for the old ssh to exit before the new one binds, and does not treat it as an orphan", async () => {
  start();
  await connected();
  const old = last();
  rows = [row({ name: "office", pid: old.pid })]; // the rename moved the row and its pid
  sup.kick();
  expect(old.signals).toEqual(["SIGTERM"]);
  expect(orphans).toEqual([]);
  expect(kids.length).toBe(1);
  expect(view("office").state).toBe("connecting");
  old.exit(0);
  await flush();
  expect(kids.length).toBe(2);
  expect(last().argv).toContain("127.0.0.1:5858:127.0.0.1:5757");
  expect(sup.views().map((v) => v.name)).toEqual(["office"]);
});

test("wake after a long outage starts fresh: no straight flip to down, no notice", async () => {
  start();
  for (let t = 0; t < OUTAGE_NOTICE_MS - 2 * TICK_MS; t += TICK_MS) await advance(TICK_MS);
  expect(view().state).toBe("reconnecting");
  clock += OUTAGE_NOTICE_MS; // slept long enough to pass the threshold
  await advance(TICK_MS);
  expect(view()).toMatchObject({ state: "connecting", outageSince: null });
  expect(notices).toEqual([]);
});

test("a probe answer from an earlier connect is ignored", async () => {
  const pending: ((r: ProbeResult) => void)[] = [];
  start(() => new Promise<ProbeResult>((res) => pending.push(res)));
  await advance(PROBE_EVERY_MS); // probe of connect 1 in flight
  last().exit(255, "Connection closed\n");
  await flush();
  pending[0]!({ ok: true, latencyMs: 5 });
  await flush();
  expect(view().state).toBe("reconnecting");
});

test("orphan check: only an ssh whose argv forwards our port is killed", () => {
  expect(isTunnelCommand("/usr/bin/ssh -N -o BatchMode=yes -L 127.0.0.1:5858:127.0.0.1:5757 box", 5858)).toBe(true);
  expect(isTunnelCommand("ssh -N -L 127.0.0.1:5859:127.0.0.1:5757 box", 5858)).toBe(false);
  const killed: number[] = [];
  const ops = (command: string | null) => ({ command: () => command, kill: (pid: number) => void killed.push(pid) });
  killOrphanTunnel(7, 5858, () => {}, ops("vim notes -L 127.0.0.1:5858: ssh"));
  killOrphanTunnel(8, 5858, () => {}, ops(null));
  killOrphanTunnel(9, 5858, () => {}, ops("ssh -N -L 127.0.0.1:5858:127.0.0.1:5757 box"));
  expect(killed).toEqual([9]);
});

test("a row without a registered label gets `nodes label` once per connect; success pushes the label, failure keeps 127.0.0.1", async () => {
  const calls: string[] = [];
  let ok = false;
  const logs: string[] = [];
  start(undefined, {
    log: (l) => void logs.push(l),
    registerLabel: async (name, alias) => {
      calls.push(`${name}@${alias}`);
      if (ok) rows = [row({ localhostNames: true, label: "r1" })]; // the real one stores it in nodes.db, which the next scan reads
      return ok ? { label: "r1", ok: true, reason: null } : { label: "r1", ok: false, reason: "nodes label on a1 failed (exit 1): unknown nodes subcommand" };
    },
  });
  await connected();
  await advance(REPROBE_MS * 2); // re-probes of the same connection do not ask again
  expect(calls).toEqual(["r1@a1"]);
  expect(view().label).toBeNull();
  expect(logs).toContainEqual(expect.stringMatching(/^debug: r1: keeping 127\.0\.0\.1: nodes label on a1 failed/));
  probeOk = false;
  await advance(REPROBE_MS * 2); // two misses end the tunnel; it reconnects
  expect(view().state).toBe("reconnecting");
  ok = true;
  probeOk = true;
  await advance(60_000); // the backoff, then a fresh connect
  expect(view().state).toBe("connected");
  expect(calls).toEqual(["r1@a1", "r1@a1"]);
  expect(view().label).toBe("r1");
  expect(changes.at(-1)!.find((v) => v.name === "r1")!.label).toBe("r1");
});

test("a row whose label the remote accepts is registered once per connect (idempotent), then only checked over http", async () => {
  rows = [row({ localhostNames: true, label: "noc" })];
  let asked = 0;
  const checked: string[] = [];
  start(undefined, { registerLabel: async () => { asked++; return { label: "noc", ok: true, reason: null }; }, checkLabel: async (port, label) => { checked.push(`${label}:${port}`); return true; } });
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
  start(undefined, {
    // test-only: the remote answers 403 "forbidden host" until `nodes label` ran on the upgraded release
    checkLabel: async () => upgraded && calls.length > 1,
    registerLabel: async (name) => {
      calls.push(name);
      if (upgraded) rows = [row({ label: "office", localhostNames: true })];
      return upgraded ? { label: "office", ok: true, reason: null } : { label: "office", ok: false, reason: "unknown nodes subcommand" };
    },
  });
  await connected();
  expect(calls).toEqual(["r1"]);
  upgraded = true; // installed on the remote; the tunnel never dropped
  await advance(LABEL_RETRY_MS - REPROBE_MS);
  expect(calls).toEqual(["r1"]); // rate limit: not before LABEL_RETRY_MS after the last call
  await advance(REPROBE_MS);
  expect(calls).toEqual(["r1", "r1"]);
  expect(view()).toMatchObject({ state: "connected", label: "office" });
  expect(changes.at(-1)!.find((v) => v.name === "r1")!.label).toBe("office");
  await advance(LABEL_RETRY_MS * 2);
  expect(calls.length).toBe(2); // accepted now: checks only
});

test("a remote that never accepts labels costs one ssh per connect and per LABEL_RETRY_MS, not one per probe", async () => {
  rows = [row({ label: "old" })];
  let calls = 0;
  let checks = 0;
  start(undefined, { checkLabel: async () => { checks++; return false; }, registerLabel: async () => { calls++; return { label: "old", ok: false, reason: "unknown nodes subcommand" }; } });
  await connected();
  await advance(LABEL_RETRY_MS * 3);
  expect(checks).toBe((LABEL_RETRY_MS * 3) / REPROBE_MS);
  expect(calls).toBe(1 + 3);
  expect(view().label).toBeNull();
});

test("a refused name falls back to 127.0.0.1 at once (inside the retry window), stays hidden across scans and a failed re-register", async () => {
  rows = [row({ label: "noc", localhostNames: true })]; // nodes.db still says accepted
  let refused = false;
  let calls = 0;
  start(undefined, { checkLabel: async () => !refused, registerLabel: async () => ({ label: "noc", ok: ++calls !== 2, reason: "timed out" }) });
  await connected();
  expect(view().label).toBe("noc");
  refused = true; // the remote lost the label minutes after the connect
  await advance(REPROBE_MS);
  expect([calls, view().label, changes.at(-1)!.find((v) => v.name === "r1")!.label]).toEqual([1, null, null]); // not due, hidden at once
  await advance(LABEL_RETRY_MS); // scans re-read the row; the due re-register fails
  expect([calls, view().label]).toEqual([2, null]);
  refused = false;
  await advance(LABEL_RETRY_MS);
  expect([calls, view().label]).toEqual([3, "noc"]); // registered again: the name comes back
});

test("a label check that gets no answer neither registers nor changes the label", async () => {
  rows = [row({ label: "noc", localhostNames: true })];
  let calls = 0;
  start(undefined, { checkLabel: async () => null, registerLabel: async () => { calls++; return { label: "noc", ok: true, reason: null }; } });
  await connected();
  await advance(LABEL_RETRY_MS * 2);
  expect(calls).toBe(1);
  expect(view().label).toBe("noc");
});
