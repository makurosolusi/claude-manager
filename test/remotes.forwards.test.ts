import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { addForward, assertPort, checkPort, forwardRows, heldPorts, nextFreePort, parseForward, portFree, removeForward } from "../src/nodes/remotes.forwards.ts";
import { editRemote, pickPort } from "../src/nodes/remotes.service.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
let servers: Server[] = [];
const ok = async () => true; // test-only: every port is free
const DASH = () => 5757;
beforeEach(() => {
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('r1','r1-ssh',1), ('r2','r2-ssh',1)");
});
afterEach(() => { db.close(); for (const s of servers) s.close(); servers = []; });

/** Listens on host:port (0 = ephemeral); resolves the port, or null when this machine lacks that address. */
function listen(host: string, port = 0): Promise<number | null> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(null));
    s.listen({ host, port, exclusive: true }, () => { servers.push(s); resolve((s.address() as { port: number }).port); });
  });
}
/** An ephemeral port that is free right now on 127.0.0.1. */
async function freePort(): Promise<number> {
  const p = (await listen("127.0.0.1"))!;
  servers.pop()!.close();
  await Bun.sleep(10);
  return p;
}

test("parseForward reads local:remote and refuses anything else", () => {
  expect(parseForward("3000:3001")).toEqual({ localPort: 3000, remotePort: 3001 });
  for (const bad of ["3000", "a:b", "0:80", "80:0", "65536:80", "80:65536", "80:80:80", "-1:80", " ", "80:", ":80"]) expect(() => parseForward(bad)).toThrow();
  expect(() => assertPort(1.5)).toThrow();
  expect(assertPort(65535)).toBe(65535);
});

test("portFree is false when 127.0.0.1 or ::1 holds the port, true when both are free", async () => {
  const p4 = (await listen("127.0.0.1"))!;
  expect(await portFree(p4)).toBe(false);
  const p6 = await listen("::1");
  if (p6 !== null) expect(await portFree(p6)).toBe(false); // a laptop dev server on [::1] only: the browser's localhost may reach it
  expect(await portFree(await freePort())).toBe(true);
});

test("nextFreePort walks up from the busy port, skipping taken ones, and gives up after the range", async () => {
  const busy = new Set([101, 103]);
  const free = async (p: number) => !busy.has(p);
  expect(await nextFreePort(100, free)).toBe(102);
  expect(await nextFreePort(100, free, new Set([102]))).toBe(104);
  expect(await nextFreePort(100, async () => false)).toBeNull();
  expect(await nextFreePort(65535, ok)).toBeNull();
});

test("checkPort reports busy for a port a remote or forward holds, with the next free one", async () => {
  db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('r1', 5858, 5757, 1)");
  expect(await checkPort(heldPorts(db), 5858, ok)).toEqual({ port: 5858, free: false, suggested: 5859 });
  expect(await checkPort(heldPorts(db), 7000, ok)).toEqual({ port: 7000, free: true, suggested: null });
  expect(() => checkPort(heldPorts(db), 0, ok)).toThrow();
});

test("addForward stores the forward with defaults and lists it", async () => {
  const f = await addForward(db, "r1", { localPort: 3000, remotePort: 3000 }, { portFree: ok, dashboardPort: DASH });
  expect(f).toMatchObject({ node: "r1", alias: "r1-ssh", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000, label: null });
  await addForward(db, "r1", { localPort: 3001, remotePort: 80, remoteHost: "[::1]", label: "  web  " }, { portFree: ok, dashboardPort: DASH });
  expect(forwardRows(db, "r1").map((r) => [r.localPort, r.remoteHost, r.label])).toEqual([[3000, "127.0.0.1", null], [3001, "[::1]", "web"]]);
  expect(forwardRows(db, "r2")).toEqual([]);
});

test("addForward refuses bad input without writing", async () => {
  const o = { portFree: ok, dashboardPort: DASH };
  const bad = [{ localPort: 0, remotePort: 80 }, { localPort: 80, remotePort: 70000 }, { localPort: 80, remotePort: 80, remoteHost: "-oX" }, { localPort: 80, remotePort: 80, remoteHost: "a:b" }, { localPort: 80, remotePort: 80, label: "x".repeat(61) }, { localPort: 80, remotePort: 80, label: "a\nb" }];
  for (const input of bad) await expect(addForward(db, "r1", input, o)).rejects.toThrow();
  await expect(addForward(db, "ghost", { localPort: 80, remotePort: 80 }, o)).rejects.toThrow(/unknown node/);
  expect(forwardRows(db)).toEqual([]);
});

test("addForward refuses a port held by a remote, a forward, the laptop's dashboard or the remote's own dashboard", async () => {
  db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('r1', 5858, 6000, 1)");
  const o = { portFree: ok, dashboardPort: DASH };
  await addForward(db, "r2", { localPort: 3000, remotePort: 80 }, o);
  await expect(addForward(db, "r1", { localPort: 5858, remotePort: 80 }, o)).rejects.toThrow(/dashboard tunnel of a remote/);
  await expect(addForward(db, "r1", { localPort: 3000, remotePort: 80 }, o)).rejects.toThrow(/already a forward/);
  await expect(addForward(db, "r1", { localPort: 5757, remotePort: 80 }, o)).rejects.toThrow(/this computer's dashboard/);
  await expect(addForward(db, "r1", { localPort: 6000, remotePort: 80 }, o)).rejects.toThrow(/dashboard port of r1/);
  expect(forwardRows(db).map((r) => r.localPort)).toEqual([3000]);
});

test("a port another program holds is refused with the next free one", async () => {
  const busy = (await listen("127.0.0.1"))!;
  const err = await addForward(db, "r1", { localPort: busy, remotePort: 80 }, { dashboardPort: DASH }).catch((e: Error) => e);
  expect((err as Error).message).toContain(`laptop port ${busy} is in use by another program`);
  expect((err as Error).message).toMatch(/; \d+ is free/);
  expect(forwardRows(db)).toEqual([]);
});

test("removeForward deletes one row; a missing one is not_found", async () => {
  await addForward(db, "r1", { localPort: 3000, remotePort: 80 }, { portFree: ok, dashboardPort: DASH });
  removeForward(db, "r1", 3000);
  expect(forwardRows(db)).toEqual([]);
  expect(() => removeForward(db, "r1", 3000)).toThrow(/no forward on laptop port 3000/);
});

test("tunnel port choice and edits skip forward ports; a rename moves the forwards", async () => {
  await addForward(db, "r1", { localPort: 5858, remotePort: 80 }, { portFree: ok, dashboardPort: DASH });
  expect(pickPort(db, () => true)).toBe(5859);
  db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('r2', 5859, 5757, 1)");
  const c = { db, ssh: async () => { throw new Error("no ssh expected"); }, now: () => 1, host: "laptop" };
  await expect(editRemote(c, "r2", { localPort: 5858 }, { bindable: () => true })).rejects.toThrow(/used by a port forward/);
  await editRemote(c, "r1", { newName: "office" }, { bindable: () => true });
  expect(forwardRows(db, "office").map((r) => r.localPort)).toEqual([5858]);
});
