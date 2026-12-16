import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { UiEvent } from "../src/host/chat.events.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { markHostRestarts } from "../src/host/crash.resume.ts";
import type { HandoffFile } from "../src/host/host.handoff.types.ts";
import type { HostState } from "../src/host/host.types.ts";
import { checkpointPath } from "../src/host/manager.checkpoint.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A host killed without a handoff (autopilot's forced restart of a frozen host): the next host adopts each chat child
// from the checkpoint the old host kept current, never a reused pid, and resumes a child that died at most once.

const tmp = useTempHome();
const pids: number[] = [];
const procs: Bun.Subprocess[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
});

const readCheckpoint = (id: string) => JSON.parse(readFileSync(checkpointPath(id), "utf8")) as HandoffFile;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
};

/** A host with one echoing child and one turn written, then killed: it stops reading and leaves no handoff.json. */
async function killedHost() {
  let saved: HostState | null = null;
  const save = (s: HostState) => void (saved = structuredClone(s));
  const r1 = setup({ save });
  Object.assign(r1.env, { FAKE_CLAUDE_ECHO: "1" });
  const rec = await r1.reg.start({ cwd: projectIn(tmp.home, "p1") });
  const pid = one(r1.reg, rec.id).pid!;
  pids.push(pid);
  const uuid = crypto.randomUUID();
  await r1.reg.send(rec.id, "one", uuid);
  await r1.until(() => (r1.evs().some((e) => e.type === "user" && e.uuid === uuid) ? true : undefined), "the echo");
  const ckpt = readCheckpoint(rec.id);
  // The stand-in for SIGKILL of a frozen host: its reading stops, and the handoff it would write never exists.
  regs.splice(regs.indexOf(r1.reg), 1);
  await r1.reg.handoffAll();
  rmSync(childPaths(rec.id).handoff);
  return { rec, pid, uuid, ckpt, save, saved: () => saved! };
}

describe("checkpoint", () => {
  test("is written at spawn and rewritten when a turn is sent", async () => {
    const r = setup();
    Object.assign(r.env, { FAKE_CLAUDE_ECHO: "1" });
    const rec = await r.reg.start({ cwd: projectIn(tmp.home, "p1") });
    await r.until(() => (existsSync(checkpointPath(rec.id)) ? true : undefined), "the spawn checkpoint");
    expect(readCheckpoint(rec.id)).toMatchObject({ id: rec.id, pid: one(r.reg, rec.id).pid!, turnOpen: false, unechoed: [] });
    const uuid = crypto.randomUUID();
    await r.reg.send(rec.id, "hello", uuid);
    await Bun.sleep(0);
    expect(readCheckpoint(rec.id)).toMatchObject({ turnOpen: true, unechoed: [{ uuid }] });
  });

  test("a forced restart: the next host adopts the live child from it, once; the child keeps working", async () => {
    const k = await killedHost();
    expect(k.ckpt.unechoed.map((u) => u.uuid)).toEqual([k.uuid]);
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(r2.reg.bootOrphans).toEqual([]); // not reaped
    markHostRestarts(r2.reg);
    expect(one(r2.reg, k.rec.id).note).toBeUndefined(); // nothing was cut
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 1, resumed: 0, lost: 0 });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 1, resumed: 0 }); // idempotent: never adopted twice
    expect(one(r2.reg, k.rec.id).pid).toBe(k.pid);
    expect(alive(k.pid)).toBe(true);
    const two = crypto.randomUUID();
    await r2.reg.send(k.rec.id, "two", two);
    await r2.until(() => (r2.evs().some((e: UiEvent) => e.type === "user" && e.uuid === two) ? true : undefined), "the echo under the new host");
  }, 20_000);

  test("a child that died with the host is resumed through its exit once; a later boot does not again", async () => {
    const k = await killedHost();
    process.kill(k.pid, "SIGKILL");
    await Bun.sleep(100);
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 1 });
    await r2.until(() => (one(r2.reg, k.rec.id).pid === null ? true : undefined), "the exit of the dead child");
    expect(existsSync(childPaths(k.rec.id).dir)).toBe(false);
    regs.splice(regs.indexOf(r2.reg), 1);
    const r3 = setup({ state: k.saved(), save: k.save });
    expect(await r3.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 0 });
    expect(r3.reg.bootOrphans).toEqual([]);
  }, 20_000);

  test("a reused pid running another command is never adopted nor signalled", async () => {
    const k = await killedHost();
    const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], { stdout: "ignore", stderr: "ignore" });
    procs.push(other);
    writeFileSync(checkpointPath(k.rec.id), JSON.stringify({ ...k.ckpt, pid: other.pid }));
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0 });
    expect(one(r2.reg, k.rec.id).pid).not.toBe(other.pid);
    expect(alive(other.pid)).toBe(true);
  }, 20_000);
});
