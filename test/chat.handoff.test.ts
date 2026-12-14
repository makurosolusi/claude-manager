import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { childIdentity, childPaths, parseLstart, sameProcess } from "../src/host/chat.stdio.ts";
import type { ImageBlock } from "../src/host/chat.attachments.ts";
import type { ChildMeta } from "../src/host/host.handoff.types.ts";
import { mcpConfigPath } from "../src/host/manager.spawn.ts";
import { useTempHome } from "./test.home.ts";

// A REAL fake-claude process across a simulated host handoff: host A spawns it on the FIFO and files, hands it off,
// host B adopts it from the snapshot. Every line the child wrote and every message sent must be published exactly once.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const tmp = useTempHome();

const until = async (pred: () => boolean, what: string, ms = 5000) => {
  for (const end = Date.now() + ms; !pred(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`no ${what} within ${ms} ms`);
};

const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
});
const dead = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
};

function launch() {
  const id = crypto.randomUUID();
  const log = join(tmp.home, `${id}.log`);
  const cmd = [process.execPath, FAKE, "--mcp-config", mcpConfigPath(id)];
  const a = ChatProcess.spawn(cmd, { cwd: tmp.home, env: { ...process.env, FAKE_CLAUDE_ECHO: "1", FAKE_CLAUDE_LOG: log }, id });
  const evA: UiEvent[] = [];
  a.onEvent((e) => evA.push(e));
  pids.push(a.pid);
  return { id, log, a, evA };
}

const echoes = (evs: UiEvent[]) => evs.flatMap((e) => (e.type === "user" ? [e.uuid] : []));
const ticks = (evs: UiEvent[]) => evs.flatMap((e) => (e.type === "message" && e.msgId.startsWith("tick-") ? [Number(e.msgId.slice(5))] : []));

describe("chat child handoff (real process)", () => {
  test("no message or output line is lost or duplicated across a handoff; workLost is computed as 0", async () => {
    const { id, log, a, evA } = launch();
    const p = childPaths(id);
    expect(statSync(p.dir).mode & 0o777).toBe(0o700);
    for (const f of [p.inFifo, p.out, p.err, p.inLog, p.meta]) expect(statSync(f).mode & 0o777).toBe(0o600);
    const sent: string[] = [];
    const send = (c: ChatProcess, text = "hi", images: ImageBlock[] = []) => {
      const uuid = crypto.randomUUID();
      sent.push(uuid);
      c.send(text, uuid, images);
    };
    for (let i = 0; i < 3; i++) send(a);
    await until(() => echoes(evA).length === 3, "3 echoes on A");
    send(a, "x".repeat(30_000)); // a large line still in the writer queue at handoff
    send(a, "image", [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(1024 * 1024) } }]); // 1 MB: far past the pipe buffer
    send(a);
    const snap = await a.handoff(5000);
    expect(snap).not.toBeNull();
    const meta = JSON.parse(readFileSync(p.meta, "utf8")) as ChildMeta;
    expect(meta.pid).toBe(a.pid);
    await Bun.sleep(300); // the gap: the child keeps ticking and echoing into its out file

    const alive = sameProcess(meta, mcpConfigPath(id));
    expect(alive).toBe(true);
    const b = ChatProcess.reattach(id, meta.pid, snap!, alive);
    const evB: UiEvent[] = [];
    b.onEvent((e) => evB.push(e));
    expect(b.ring.snapshot().length).toBe(a.ring.snapshot().length); // the ring is loaded, not replayed through subscribers
    for (let i = 0; i < 2; i++) send(b);
    await until(() => echoes([...evA, ...evB]).length === sent.length, "every echo");
    await b.stop();
    expect(existsSync(p.dir)).toBe(false); // the conversation files go with the child

    const all = [...evA, ...evB];
    const lines = readFileSync(log, "utf8").split("\n");
    const written = lines.filter((l) => l.startsWith("tick ")).length;
    const got = new Set(lines.filter((l) => l.startsWith("got ")).map((l) => l.slice(4)));
    const published = ticks(all);
    expect(new Set(published).size).toBe(published.length); // no duplicate
    expect(published).toEqual(Array.from({ length: published.length }, (_, i) => i + 1)); // contiguous
    expect(new Set(echoes(all)).size).toBe(echoes(all).length);
    expect(sent.every((u) => got.has(u))).toBe(true);
    const cut = 0;
    const workLost = (sent.length - echoes(all).length) + (written - published.length) + cut;
    expect(workLost).toBe(0);
  }, 20_000);

  test("a child that died in the gap is drained (every line it wrote is published), then exits; its unread turn is handed on", async () => {
    const { id, a, evA } = launch();
    await until(() => ticks(evA).length > 0, "a tick");
    process.kill(a.pid, "SIGSTOP"); // reads nothing more: the next turn stays in the FIFO
    a.send("never read", "u-unread");
    const snap = await a.handoff(5000);
    expect(snap?.unechoed).toEqual([{ uuid: "u-unread", text: "never read" }]);
    process.kill(a.pid, "SIGKILL");
    await until(() => dead(a.pid), "the child's death");
    const written = readFileSync(childPaths(id).out, "utf8").split("\n").filter((l) => l.includes('"tick-')).length;

    const meta = JSON.parse(readFileSync(childPaths(id).meta, "utf8")) as ChildMeta;
    const alive = sameProcess(meta, mcpConfigPath(id));
    expect(alive).toBe(false);
    const b = ChatProcess.reattach(id, meta.pid, snap!, alive);
    const evB: UiEvent[] = [];
    b.onEvent((e) => evB.push(e));
    const exit = await b.exited;
    expect(exit.code).toBeNull();
    expect(ticks([...evA, ...evB]).length).toBe(written);
    expect(b.unechoedTurns().map((t) => t.text)).toEqual(["never read"]);
  }, 20_000);

  test("files that vanish mean the child is lost: it is stopped and its exit reported once, and the poll stops", async () => {
    const { id, a } = launch();
    await until(() => a.ring.snapshot().length > 0, "a tick");
    rmSync(childPaths(id).dir, { recursive: true, force: true });
    expect((await a.exited).code).toBeNull();
    await until(() => dead(a.pid), "the child's death");
  }, 20_000);

  test("start times are read in the C locale and UTC; another locale is unreadable, and then the argv marker decides", async () => {
    expect(parseLstart("Mon Dec 14 10:00:00 2026")).toBe(Date.UTC(2026, 11, 14, 10, 0, 0));
    expect(parseLstart("Mo 14 Dez 10:00:00 2026")).toBeNull(); // de_DE
    const { id, a } = launch();
    const marker = mcpConfigPath(id);
    const meta = JSON.parse(readFileSync(childPaths(id).meta, "utf8")) as ChildMeta;
    expect(meta.startMs).toBeGreaterThan(0); // read with LC_ALL=C TZ=UTC whatever this shell's locale
    expect(childIdentity(meta, marker)).toBe("same");
    expect(childIdentity(meta, marker, () => null)).toBe("same"); // unreadable now: the marker proves it is ours
    expect(childIdentity({ ...meta, startMs: 0 }, marker)).toBe("same"); // unreadable at spawn
    expect(childIdentity(meta, marker, () => meta.startMs + 60_000)).toBe("marked"); // ours, but another process
    expect(childIdentity(meta, mcpConfigPath(crypto.randomUUID()))).toBe("none");
    await a.stop();
  }, 20_000);

  test("a reused pid is never adopted: the argv must carry the manager's --mcp-config", () => {
    expect(sameProcess({ pid: process.pid, startMs: Date.now() }, mcpConfigPath(crypto.randomUUID()))).toBe(false);
  });
});
