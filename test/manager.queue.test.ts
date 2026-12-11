import { afterEach, describe, expect, test } from "bun:test";
import type { HostState } from "../src/host/host.types.ts";
import { QUEUE_MAX } from "../src/host/manager.queue.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

/** A chat whose first turn stays open until interrupted; the next two turns end by themselves. */
async function working(o: { save?: (s: HostState) => void } = {}) {
  const s = setup({ fixture: "queue-turns", ...o });
  const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "run sleep 60" });
  await s.until(() => s.evs().find((e) => e.type === "message" && e.toolUses.length > 0), "tool call");
  const started = () => s.evs().flatMap((e) => (e.type === "lifecycle" && e.state === "started" ? [e.commandUuid] : []));
  return { ...s, m, started };
}

describe("owner messages while a turn runs", () => {
  test("are held, shown on the record, and written in order once the turn ends", async () => {
    const w = await working();
    const first = await w.reg.sendOwner(w.m.id, "one", "u-1", "loopback");
    const second = await w.reg.sendOwner(w.m.id, "two", "u-2", "loopback");
    expect([first, second]).toEqual(["queued", "queued"]);
    expect(one(w.reg, w.m.id).queue?.map((q) => q.text)).toEqual(["one", "two"]);
    expect(w.started()).toHaveLength(1); // nothing reached the child yet
    await w.reg.interrupt(w.m.id); // the turn ends
    await w.until(() => (w.started().length === 3 ? true : undefined), "both queued turns started");
    expect(w.started().slice(1)).toEqual(["u-1", "u-2"]);
    expect(one(w.reg, w.m.id).queue).toBeUndefined();
  });

  test("a held message can be edited or cancelled until it is delivered", async () => {
    const w = await working();
    await w.reg.sendOwner(w.m.id, "one", "u-1", "loopback");
    await w.reg.sendOwner(w.m.id, "two", "u-2", "loopback");
    expect(w.reg.changeQueued(w.m.id, "u-1", "one, edited").map((q) => q.text)).toEqual(["one, edited", "two"]);
    expect(w.reg.changeQueued(w.m.id, "u-2", null).map((q) => q.uuid)).toEqual(["u-1"]);
    const events = w.events.filter((e) => e.type === "status");
    expect(events.at(-1)).toMatchObject({ manager: { queue: [{ uuid: "u-1", text: "one, edited" }] } }); // every client sees it
    await w.reg.interrupt(w.m.id);
    await w.until(() => (w.started().length === 2 ? true : undefined), "the edited turn started");
    expect(w.started()[1]).toBe("u-1");
    expect(() => w.reg.changeQueued(w.m.id, "u-1", null)).toThrow(/not queued/); // already delivered
  });

  test("Send now interrupts the turn and its message goes before the held ones", async () => {
    const w = await working();
    await w.reg.sendOwner(w.m.id, "later", "u-late", "loopback");
    expect(await w.reg.sendOwner(w.m.id, "now", "u-now", "loopback", [], true)).toBe("queued");
    await w.until(() => (w.started().length === 3 ? true : undefined), "both turns started");
    expect(w.started().slice(1)).toEqual(["u-now", "u-late"]);
    expect(w.children).toHaveLength(1); // the same child: nothing was killed
  });

  test("a message to an idle chat is written at once and the held ones are saved with the record", async () => {
    const saved: HostState[] = [];
    const w = await working({ save: (s) => saved.push(structuredClone(s)) });
    await w.reg.sendOwner(w.m.id, "held", "u-1", "loopback");
    expect(saved.at(-1)?.managers.find((m) => m.id === w.m.id)?.queue?.[0]).toMatchObject({ uuid: "u-1", text: "held", by: "loopback" });
    await w.reg.interrupt(w.m.id);
    await w.until(() => (w.started().length === 2 ? true : undefined), "held turn started");
    await w.turnEnd("u-1");
    expect(await w.reg.sendOwner(w.m.id, "idle", "u-2", "loopback")).toBe("sent");
    await w.until(() => (w.started().length === 3 ? true : undefined), "idle turn started");
  });

  test("the order is recorded when a held message is delivered, not when it is held", async () => {
    const w = await working();
    const seen: string[] = [];
    (w.reg as unknown as { d: { recordOrder: (r: unknown, t: string) => void } }).d.recordOrder = (_r, t) => seen.push(t);
    await w.reg.sendOwner(w.m.id, "git push", "u-1", "loopback");
    expect(seen).toEqual([]);
    await w.reg.interrupt(w.m.id);
    await w.until(() => (seen.length ? seen : undefined), "order recorded");
    expect(seen).toEqual(["git push"]);
  });

  test("a full queue is a 409 that says so", async () => {
    const w = await working();
    for (let i = 0; i < QUEUE_MAX; i++) await w.reg.sendOwner(w.m.id, `m${i}`, `u-${i}`, "loopback");
    await expect(w.reg.sendOwner(w.m.id, "one more", "u-x", "loopback")).rejects.toThrow(/already wait/);
  });
});
