import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HostDownError } from "../src/host/host.client.ts";
import { ensureHost, HOST_WEDGED_MS, isHostProcess, stopWedgedHost, wedgedLongEnough, type WedgeDeps } from "../src/host/host.ensure.ts";
import { ensureHostDir, hostDir, hostPidPath, hostSockPath, hostStatePath } from "../src/host/host.paths.ts";
import { hostKeyPath, writeHostKey } from "../src/host/host.key.ts";
import { listenPipe } from "../src/host/host.pipe.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { useTempHome } from "./test.home.ts";
import { isWin } from "./test.platform.ts";

// Autopilot's wedged-host recovery: a host alive but silent for 2 min is stopped with its verified children (Unix).

const home = useTempHome();
const procs: Bun.Subprocess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
});

const HOST = 5000; // test-only pids
const mgr = (id: string, pid: number | null) => ({ id, pid, cwd: "/tmp/x", restarts: [] });
const markerPath = () => join(hostDir(), "unanswered.json");
const servers: { stop: (closeActive?: boolean) => unknown }[] = [];
// Awaited: a Windows pipe frees its name only once closed, and the next test listens on the same one.
afterEach(async () => void (await Promise.all(servers.splice(0).map((s) => s.stop(true)))));

/** A process whose command line reads like the host's ("… host serve"); host.pid names it and the marker says it was already seen silent 2 min ago. */
function silentHost(): Bun.Subprocess {
  ensureHostDir();
  // A process whose command line says `host serve` (bun, not bash: a runner's `bash` may be WSL's, which exits at once).
  const p = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)", "host", "serve"], { stdout: "ignore", stderr: "ignore" });
  procs.push(p);
  writeFileSync(hostPidPath(), `${p.pid}\n`);
  writeFileSync(markerPath(), `${p.pid} ${Date.now() - HOST_WEDGED_MS - 1} 1\n`);
  return p;
}

/** A fake host socket answering `ping` after `delayMs`; the first `ignore` connections get no answer at all. */
function fakeHost(delayMs: number, ignore = 0) {
  let n = 0;
  const socket = {
    data(s: { write(d: Uint8Array): number }, chunk: Uint8Array) {
      if (n++ < ignore) return;
      const { id } = JSON.parse(new TextDecoder().decode(chunk).split("\n")[0]!) as { id: string };
      const reply = { type: "reply", id, ok: true, result: { pid: 4242, startedAt: new Date().toISOString(), uptimeMs: 1 } };
      setTimeout(() => s.write(Buffer.from(`${JSON.stringify(reply)}\n`)), delayMs);
    },
  };
  // The host's transport: a named pipe on Windows (host.pipe.ts).
  if (!isWin) return void servers.push(Bun.listen({ unix: hostSockPath(), socket }));
  const pipe = listenPipe(hostSockPath(), socket, { key: writeHostKey(hostKeyPath(hostSockPath())) }); // the key clients read
  servers.push(pipe);
  return pipe.ready;
}

/** ensureHost, killing any host it might have spawned so a failing test leaves nothing running. */
async function ensure(): Promise<unknown> {
  const res = await ensureHost({ allowStart: true }).catch((err: unknown) => err);
  if (!(res instanceof Error) && (res as { started: boolean }).started) process.kill((res as { pid: number }).pid, "SIGTERM");
  return res;
}

describe("wedged host", () => {
  test("two separate sightings at least 2 min apart are required; another pid starts over", () => {
    ensureHostDir();
    const t = 1_000_000;
    expect(wedgedLongEnough(HOST, t)).toBe(false); // one sighting is never enough
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS - 1)).toBe(false); // second sighting, too soon
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS)).toBe(true);
    expect(wedgedLongEnough(HOST + 1, t + 10 * HOST_WEDGED_MS)).toBe(false);
    writeFileSync(markerPath(), `${HOST} ${t}\n`); // unparseable (old shape): starts over as a first sighting
    expect(wedgedLongEnough(HOST, t + 10 * HOST_WEDGED_MS)).toBe(false);
  });

  test("a marker that can't be read fails with its path", () => {
    mkdirSync(markerPath(), { recursive: true });
    expect(() => wedgedLongEnough(HOST)).toThrow(`read wedged-host marker ${markerPath()}`);
  });

  test("only children ps shows as the host's own claude for that session are signalled, then the host; recorded", async () => {
    ensureHostDir();
    const managers = [mgr("sess-a", 101), mgr("sess-b", 102), mgr("sess-c", 103), mgr("sess-d", null), mgr("sess-e", 105)];
    writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers, pins: {} }));
    const ps: Record<number, { ppid: number; command: string }> = {
      101: { ppid: HOST, command: "claude --resume sess-a" }, // ours
      102: { ppid: 1, command: "claude --resume sess-b" }, // reparented: not the host's child any more
      103: { ppid: HOST, command: "vim notes" }, // recycled pid under the host
      // 105: gone
    };
    const killed: [number, string][] = [];
    let hostUp = true;
    const d: WedgeDeps = {
      ps: (pid) => ps[pid] ?? null,
      kill: (pid, sig) => {
        killed.push([pid, sig]);
        if (pid === HOST) hostUp = false;
      },
      alive: (pid) => pid === HOST && hostUp,
    };
    expect(await stopWedgedHost(HOST, d)).toEqual([101]);
    expect(killed).toEqual([[101, "SIGTERM"], [HOST, "SIGTERM"]]);
    const [dec] = readDecisions().items;
    expect(dec).toMatchObject({ worker: "autopilot", decision: "did-it-myself", summary: "autopilot recovered" });
    expect(dec!.reason).toContain(`stopped host pid ${HOST}`);
  });

  test("autopilot off: a long-silent host process is reported, never killed", async () => {
    const p = silentHost();
    writeFileSync(join(home.app, "config.json"), '{"autopilot": false}');
    expect(await ensure()).toBeInstanceOf(HostDownError);
    expect(pidAlive(p.pid)).toBe(true);
    expect(readDecisions().items).toEqual([]);
  });

  test("a slow but alive host that answers the last 8 s ping is never killed; the marker goes", async () => {
    const p = silentHost();
    await fakeHost(1500); // misses both 1 s probes, answers the patient one
    await Bun.sleep(200); // the child is listed once it started
    expect({ alive: pidAlive(p.pid), host: isHostProcess(p.pid) }).toEqual({ alive: true, host: true }); // the fixture passes for a host
    expect(await ensure()).toEqual({ started: false, pid: 4242 });
    expect(pidAlive(p.pid)).toBe(true);
    expect(existsSync(markerPath())).toBe(false);
    expect(readDecisions().items).toEqual([]);
  }, 15_000);

  test("a host answering the in-lock ping clears the marker", async () => {
    const p = silentHost();
    await fakeHost(0, 1); // the first probe (outside the lock) gets nothing, the in-lock one an answer
    expect(await ensure()).toEqual({ started: false, pid: 4242 });
    expect(pidAlive(p.pid)).toBe(true);
    expect(existsSync(markerPath())).toBe(false);
  }, 15_000);
});
