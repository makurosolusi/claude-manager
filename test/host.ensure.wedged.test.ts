import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HostDownError } from "../src/host/host.client.ts";
import { ensureHost, HOST_WEDGED_MS, stopWedgedHost, wedgedLongEnough, type WedgeDeps } from "../src/host/host.ensure.ts";
import { ensureHostDir, hostDir, hostPidPath, hostStatePath } from "../src/host/host.paths.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { useTempHome } from "./test.home.ts";

// Autopilot's wedged-host recovery: a host alive but silent for 2 min is stopped with its verified children (Unix).

const home = useTempHome();
const procs: Bun.Subprocess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
});

const HOST = 5000; // test-only pids
const mgr = (id: string, pid: number | null) => ({ id, pid, cwd: "/tmp/x", restarts: [] });

describe("wedged host", () => {
  test("the 2 min wait starts at the first sighting and restarts for another pid", () => {
    ensureHostDir();
    const t = 1_000_000;
    expect(wedgedLongEnough(HOST, t)).toBe(false);
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS - 1)).toBe(false);
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS)).toBe(true);
    expect(wedgedLongEnough(HOST + 1, t + HOST_WEDGED_MS)).toBe(false);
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
    ensureHostDir();
    writeFileSync(join(home.app, "config.json"), '{"autopilot": false}');
    // A process whose command line reads like the host's ("… host serve") and never answers on the socket.
    const p = Bun.spawn(["bash", "-c", "sleep 30; true", "host", "serve"], { stdout: "ignore", stderr: "ignore" });
    procs.push(p);
    writeFileSync(hostPidPath(), `${p.pid}\n`);
    writeFileSync(join(hostDir(), "unanswered.json"), `${p.pid} ${Date.now() - HOST_WEDGED_MS - 1}\n`);
    const res = await ensureHost({ allowStart: true }).catch((err: unknown) => err);
    if (!(res instanceof Error)) process.kill((res as { pid: number }).pid, "SIGTERM"); // never leave a spawned host behind
    expect(res).toBeInstanceOf(HostDownError);
    expect(pidAlive(p.pid)).toBe(true);
    expect(readDecisions().items).toEqual([]);
  });
});
