import { afterEach, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeForward } from "../src/nodes/forward.probe.ts";
import { forwardDir, forwardSocket, prepareForwardSocket, SOCKET_PATH_MAX } from "../src/nodes/forward.socket.ts";
import { forwardArgv, tunnelArgv } from "../src/nodes/nodes.ssh.ts";
import { isTunnelCommand, killOrphanTunnel } from "../src/nodes/remotes.probe.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let servers: Server[] = [];
afterEach(() => { for (const s of servers) s.close(); servers = []; });

test("the socket path of a forward stays under the macOS limit and its directory is owner-only", () => {
  const path = prepareForwardSocket(3000);
  expect(path).toBe(forwardSocket(3000));
  expect(Buffer.byteLength(path)).toBeLessThanOrEqual(SOCKET_PATH_MAX);
  expect(statSync(forwardDir()).mode & 0o777).toBe(0o700);
});

test("an existing directory with open permissions is tightened and a stale socket file is removed before ssh starts", () => {
  mkdirSync(forwardDir(), { recursive: true, mode: 0o755 });
  writeFileSync(forwardSocket(3000), "stale");
  prepareForwardSocket(3000);
  expect(statSync(forwardDir()).mode & 0o777).toBe(0o700);
  expect(() => statSync(forwardSocket(3000))).toThrow(/ENOENT/);
});

test("a socket path over the limit or holding a colon is refused with a reason", () => {
  const saved = process.env.CLAUDE_MANAGER_HOME;
  try {
    process.env.CLAUDE_MANAGER_HOME = join(tmpdir(), "x".repeat(SOCKET_PATH_MAX));
    expect(() => prepareForwardSocket(3000)).toThrow(/over the 103 a unix socket allows/);
    process.env.CLAUDE_MANAGER_HOME = join(tmpdir(), "a:b");
    expect(() => prepareForwardSocket(3000)).toThrow(/may not contain ":"/);
  } finally {
    process.env.CLAUDE_MANAGER_HOME = saved;
  }
});

test("forwardArgv listens on the socket file, not on a TCP port, and unlinks a stale one", () => {
  const argv = forwardArgv("box", "/run/x/3000.sock", 3001, "db.internal");
  expect(argv[argv.indexOf("-L") + 1]).toBe("/run/x/3000.sock:db.internal:3001");
  expect(argv).toContain("StreamLocalBindUnlink=yes");
  expect(argv.at(-1)).toBe("box");
  expect(argv.join(" ")).not.toContain("127.0.0.1:");
  expect(argv.filter((a) => a === "-L")).toHaveLength(1);
  for (const opt of tunnelArgv("box", 3000, 3001).slice(1, -3)) expect(argv).toContain(opt); // same hardening as the dashboard tunnel
  for (const bad of ["relative.sock", "/a:b/c.sock"]) expect(() => forwardArgv("box", bad, 80)).toThrow(/socket path/);
  expect(() => forwardArgv("box", "/s.sock", 80, "-oX")).toThrow();
});

test("probeForward connects to the socket file: connection counted on it, a missing file is a down tunnel", async () => {
  const path = join(prepareForwardSocket(3000));
  let conns = 0;
  const srv = createServer(() => { conns++; });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(path, r));
  expect(await probeForward({ path }, { holdMs: 40 })).toMatchObject({ ok: true, listening: true });
  expect(conns).toBe(1);
  await new Promise((r) => srv.close(r));
  const down = await probeForward({ path }, { holdMs: 40 });
  expect(down.ok).toBe(false);
  expect(down.ok === false && down.error).toContain("tunnel down");
});

test("orphan cleanup recognises both the old TCP form and the socket form, and nothing else", () => {
  const old = "/usr/bin/ssh -N -o BatchMode=yes -L 127.0.0.1:3000:127.0.0.1:80 box";
  const sock = `ssh -N -o StreamLocalBindUnlink=yes -L ${forwardSocket(3000)}:127.0.0.1:80 box`;
  const needles = [" -L 127.0.0.1:3000:", ` -L ${forwardSocket(3000)}:`];
  expect(isTunnelCommand(old, 3000)).toBe(true);
  expect(isTunnelCommand(sock, 3000)).toBe(false);
  for (const c of [old, sock]) expect(isTunnelCommand(c, 3000, needles)).toBe(true);
  expect(isTunnelCommand(sock.replace("3000.sock", "3001.sock"), 3000, needles)).toBe(false);
  expect(isTunnelCommand(`vim ${sock}`, 3000, needles)).toBe(false);
  const killed: number[] = [];
  const ops = (command: string) => ({ command: () => command, kill: (pid: number) => void killed.push(pid) });
  killOrphanTunnel(1, 3000, () => {}, ops(old), needles);
  killOrphanTunnel(2, 3000, () => {}, ops(sock), needles);
  killOrphanTunnel(3, 3000, () => {}, ops(sock));
  expect(killed).toEqual([1, 2]);
});
