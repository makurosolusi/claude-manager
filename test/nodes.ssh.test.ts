import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { assertAlias, REMOTE_PATH, assertNodeName, KILL_GRACE_MS, MAX_OUTPUT_BYTES, runSsh, shQuote, sshArgv, type Spawn } from "../src/nodes/nodes.ssh.ts";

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
