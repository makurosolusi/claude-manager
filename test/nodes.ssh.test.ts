import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { slurp } from "../src/nodes/nodes.supervisor.stream.ts";
import { assertAlias, assertRemoteHost, REMOTE_PATH, tunnelArgv, assertNodeName, KILL_GRACE_MS, MAX_OUTPUT_BYTES, runSsh, shQuote, sshArgv, type Spawn } from "../src/nodes/nodes.ssh.ts";

test("shQuote survives quotes, $() and newlines through a real shell", async () => {
  for (const s of ["it's", "$(touch /tmp/x)", "a\nb", "`id`; rm -rf /", "", "'"]) {
    const out = await Bun.$`sh -c ${"printf %s " + shQuote(s)}`.text();
    expect(out).toBe(s);
  }
});

test("sshArgv sets options, quotes args and guards non-join calls with CLAUDECODE=1", () => {
  const a = sshArgv("noc-1", ["managers", "message", "m1", "--text", "x'y"]);
  expect(a.slice(0, 7)).toEqual(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15"]);
  expect(a[7]).toBe("noc-1");
  expect(a[8]).toBe(`${REMOTE_PATH} 'env' 'CLAUDECODE=1' 'claude-manager' 'managers' 'message' 'm1' '--text' 'x'\\''y'`);
  expect(sshArgv("n", ["nodes", "join", "--name", "a"])[8]).not.toContain("CLAUDECODE");
  expect(sshArgv("n", ["nodes", "leave"])[8]).not.toContain("CLAUDECODE");
  expect(sshArgv("n", ["nodes", "attended", "on"])[8]).not.toContain("CLAUDECODE");
  expect(sshArgv("n", ["nodes", "label", "noc-1"])[8]).not.toContain("CLAUDECODE"); // registered by the owner-checked remotes add/edit/tunnel
  expect(sshArgv("n", ["nodes", "feedback-token"])[8]).not.toContain("CLAUDECODE"); // owner-checked Apply to all remotes; the token goes on stdin
  expect(sshArgv("n", ["feedback-token"])[8]).toContain("'env' 'CLAUDECODE=1'"); // only as a nodes verb
  for (const v of ["telegram-link", "telegram-unlink"]) expect(sshArgv("n", ["nodes", v])[8]).not.toContain("CLAUDECODE"); // owner-checked remote link; the link goes on stdin
  for (const r of [["nodes", "status"], ["nodes", "status", "--json"], ["managers", "message", "m1"]]) expect(sshArgv("n", r)[8]).toContain("'env' 'CLAUDECODE=1'");
});

test("the remote string finds claude-manager under sh with a short PATH, using only $HOME/.local/bin", () => {
  const home = mkdtempSync(join(tmpdir(), "cm-ssh-"));
  try {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", "claude-manager"), '#!/bin/sh\necho "cm:$CLAUDECODE:$*"\n', { mode: 0o755 });
    const run = (remote: string[], extra: Record<string, string> = {}) => Bun.spawnSync(["sh", "-c", sshArgv("n", remote)[8]!], { env: { HOME: home, PATH: "/usr/bin:/bin", ...extra } }).stdout.toString().trim();
    expect(run(["x", "it's"])).toBe("cm:1:x it's");
    expect(run(["nodes", "join"])).toBe("cm::nodes join");
    const other = join(home, "custom");
    mkdirSync(other);
    writeFileSync(join(other, "claude-manager"), '#!/bin/sh\necho custom\n', { mode: 0o755 });
    expect(run(["nodes", "leave"], { CLAUDE_MANAGER_INSTALL_DIR: other })).toBe("custom");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("bad aliases and names are refused", () => {
  for (const a of ["-oProxyCommand=x", "a b", "a;b", "", "x".repeat(64), "a'b", "$(x)"]) expect(() => assertAlias(a)).toThrow();
  expect(() => sshArgv("-oBad", ["nodes", "status"])).toThrow();
  expect(assertAlias("me@host.example-1")).toBe("me@host.example-1");
  expect(() => assertNodeName("a/b")).toThrow();
  expect(assertNodeName("noc-1")).toBe("noc-1");
});

const stream = (s: string) => new Response(s).body!;

test("runSsh returns output and classifies an auth failure", async () => {
  const spawn: Spawn = () => ({ exited: Promise.resolve(255), stdout: stream(""), stderr: stream("Permission denied (publickey)."), kill() {} });
  const r = await runSsh("n", ["nodes", "status"], { timeoutMs: 1000 }, spawn);
  expect(r).toMatchObject({ code: 255, authFailed: true, timedOut: false });
  const ok: Spawn = () => ({ exited: Promise.resolve(0), stdout: stream("hi"), stderr: stream(""), kill() {} });
  expect((await runSsh("n", ["x"], { timeoutMs: 1000 }, ok)).stdout).toBe("hi");
});

test("runSsh sends TERM at the timeout, then KILL after the grace", async () => {
  const sigs: string[] = [];
  let done!: (n: number) => void;
  const spawn: Spawn = () => ({
    exited: new Promise<number>((r) => (done = r)), stdout: stream(""), stderr: stream(""),
    kill(sig) { sigs.push(String(sig)); if (sig === "SIGKILL") done(137); },
  });
  const t0 = Date.now();
  const r = await runSsh("n", ["x"], { timeoutMs: 50 }, spawn);
  expect(sigs).toEqual(["SIGTERM", "SIGKILL"]);
  expect(r.timedOut).toBe(true);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(50 + KILL_GRACE_MS - 100);
});

test("runSsh kills the call and throws when output passes the cap; a throwing spawn gets context", async () => {
  const sigs: string[] = [];
  const big = new Blob([new Uint8Array(MAX_OUTPUT_BYTES + 10).fill(97)]).stream();
  const spawn: Spawn = () => ({ exited: Promise.resolve(0), stdout: big, stderr: stream(""), kill(s) { sigs.push(String(s)); } });
  await expect(runSsh("n", ["nodes", "status"], { timeoutMs: 5000 }, spawn)).rejects.toThrow(/call killed/);
  expect(sigs).toContain("SIGKILL");
  const boom: Spawn = () => { throw new Error("ENOENT"); };
  await expect(runSsh("n", ["nodes", "status"], { timeoutMs: 5000 }, boom)).rejects.toThrow(/could not start ssh for n/);
});

test("the route word events is no node name", () => {
  expect(() => assertNodeName("events")).toThrow(/reserved/);
  expect(assertNodeName("events2")).toBe("events2");
});

test("tunnelArgv binds the laptop side to 127.0.0.1 and puts the remote host inside the single -L value", () => {
  const dash = tunnelArgv("box", 5858, 5757);
  expect(dash[dash.indexOf("-L") + 1]).toBe("127.0.0.1:5858:127.0.0.1:5757");
  for (const [host, want] of [["db.internal", "127.0.0.1:3000:db.internal:5432"], ["10.0.0.5", "127.0.0.1:3000:10.0.0.5:5432"], ["[::1]", "127.0.0.1:3000:[::1]:5432"], ["localhost", "127.0.0.1:3000:localhost:5432"]] as const) {
    const argv = tunnelArgv("box", 3000, 5432, host);
    expect(argv[argv.indexOf("-L") + 1]).toBe(want);
    expect(argv.at(-1)).toBe("box");
    expect(argv.filter((a) => a === "-L")).toHaveLength(1);
  }
});

test("a remote host that could be an option or carry extra syntax is refused", () => {
  for (const bad of ["", "-oProxyCommand=x", "-h", "a:b", "::1", "[::1", "[]", "[abc]", "host name", "a;b", "$(id)", "1.2.3.999", "a/b", "[::1]:22"]) {
    expect(() => assertRemoteHost(bad)).toThrow();
    expect(() => tunnelArgv("box", 3000, 5432, bad)).toThrow();
  }
  expect(assertRemoteHost("[fe80::1]")).toBe("[fe80::1]");
});

test("tunnelArgv refuses ports outside 1-65535", () => {
  for (const p of [0, 65536, -1, 1.5, NaN]) expect(() => tunnelArgv("box", p, 80)).toThrow(/invalid tunnel port/);
  expect(() => tunnelArgv("box", 80, 0)).toThrow(/invalid tunnel port/);
});

test("slurp keeps the tail of stderr: the exit reason comes after the noise", async () => {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode("open failed: x\n".repeat(1000))); c.enqueue(enc.encode("Address already in use")); c.close(); } });
  const out = await slurp(stream, () => {});
  expect(out.length).toBeLessThanOrEqual(4096);
  expect(out.endsWith("Address already in use")).toBe(true);
});
