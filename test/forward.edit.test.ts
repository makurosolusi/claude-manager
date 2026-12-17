import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { addForward, editForward, forwardRows, setForwardPid } from "../src/nodes/remotes.forwards.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
const ok = async () => true; // test-only: every port is free
const o = { portFree: ok, dashboardPort: () => 5757 };
beforeEach(async () => {
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('r1','r1-ssh',1), ('r2','r2-ssh',1)");
  await addForward(db, "r1", { localPort: 3000, remotePort: 80, label: "web" }, o);
  await addForward(db, "r1", { localPort: 3001, remotePort: 81 }, o);
});
afterEach(() => db.close());

test("editForward changes only the given fields and returns the stored row", async () => {
  const f = await editForward(db, "r1", 3000, { remotePort: 8080, remoteHost: "db.internal" }, o);
  expect(f).toMatchObject({ node: "r1", localPort: 3000, remotePort: 8080, remoteHost: "db.internal", label: "web", paused: false });
  expect((await editForward(db, "r1", 3000, { label: null }, o)).label).toBeNull();
  expect((await editForward(db, "r1", 3000, { label: "  api  " }, o)).label).toBe("api");
});

test("pause and resume flip the stored flag and keep the row", async () => {
  expect((await editForward(db, "r1", 3000, { paused: true }, o)).paused).toBe(true);
  expect(forwardRows(db, "r1").map((f) => [f.localPort, f.paused])).toEqual([[3000, true], [3001, false]]);
  expect((await editForward(db, "r1", 3000, { paused: false }, o)).paused).toBe(false);
});

test("a new laptop port is checked like an added one, moves the row and clears the recorded pid", async () => {
  setForwardPid(db, "r1", 3000, 4242);
  const f = await editForward(db, "r1", 3000, { localPort: 3500 }, o);
  expect(f).toMatchObject({ localPort: 3500, pid: null });
  expect(forwardRows(db, "r1").map((r) => r.localPort)).toEqual([3001, 3500]);
  await expect(editForward(db, "r1", 3500, { localPort: 3001 }, o)).rejects.toThrow(/already a forward/);
  await expect(editForward(db, "r1", 3500, { localPort: 5757 }, o)).rejects.toThrow(/dashboard/);
  await expect(editForward(db, "r1", 3500, { localPort: 3600 }, { ...o, portFree: async (p) => p !== 3600 })).rejects.toThrow(/in use by another program; 3601 is free/);
  expect(forwardRows(db, "r1").map((r) => r.localPort)).toEqual([3001, 3500]);
});

test("the port is not tested when it stays the same (its own listener holds it)", async () => {
  const busy = { ...o, portFree: async () => false };
  expect((await editForward(db, "r1", 3000, { localPort: 3000, remotePort: 90 }, busy)).remotePort).toBe(90);
});

test("an empty patch, bad values and a missing forward are refused and change nothing", async () => {
  await expect(editForward(db, "r1", 3000, {}, o)).rejects.toThrow(/nothing to change/);
  await expect(editForward(db, "r1", 3000, { paused: "yes" as unknown as boolean }, o)).rejects.toThrow(/paused/);
  await expect(editForward(db, "r1", 3000, { remotePort: 0 }, o)).rejects.toThrow(/invalid port/);
  await expect(editForward(db, "r1", 3000, { remoteHost: "-oX" }, o)).rejects.toThrow(/invalid remote host/);
  await expect(editForward(db, "r1", 3000, { remoteHost: 5 as unknown as string }, o)).rejects.toThrow(/invalid remote host/);
  await expect(editForward(db, "r1", 3000, { label: "a\nb" }, o)).rejects.toThrow(/invalid label/);
  await expect(editForward(db, "r1", 3999, { paused: true }, o)).rejects.toMatchObject({ reason: "not_found" });
  await expect(editForward(db, "r2", 3000, { paused: true }, o)).rejects.toMatchObject({ reason: "not_found" });
  expect(forwardRows(db, "r1").map((f) => [f.localPort, f.remotePort, f.remoteHost, f.label, f.paused])).toEqual([[3000, 80, "127.0.0.1", "web", false], [3001, 81, "127.0.0.1", null, false]]);
});

test("a file from before pausing gains the column once, and its forwards read as running", () => {
  db.close();
  const path = join(nodesDir(), "nodes.db");
  const raw = new Database(path);
  raw.run("ALTER TABLE forwards DROP COLUMN paused");
  expect(raw.query<{ name: string }, []>("PRAGMA table_info(forwards)").all().some((c) => c.name === "paused")).toBe(false);
  raw.close();
  db = openNodesDb();
  openNodesDb().close(); // a second open must not add it again
  expect(db.query<{ name: string }, []>("PRAGMA table_info(forwards)").all().filter((c) => c.name === "paused")).toHaveLength(1);
  expect(forwardRows(db).map((f) => [f.localPort, f.paused])).toEqual([[3000, false], [3001, false]]);
});
