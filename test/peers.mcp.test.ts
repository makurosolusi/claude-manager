import { expect, test } from "bun:test";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { peerTools } from "../src/peers/peers.mcp.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { saveState } from "../src/host/host.state.ts";
import { dropMessageLock, writeMessageLock } from "../src/policy/message.lock.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const deps = { managerId: "not-a-host-manager", call: async () => ({}), loadConfig: async () => ({}) as never };

test("no tools until peers is in use on this device", () => {
  expect(peerTools(deps)).toEqual([]);
});

test("a manager gets contacts, find, call, open, send and read, and nothing that posts as a person or links devices", () => {
  openPeersDb().close(); // peers is now in use here
  const names = peerTools(deps).map((t) => t.name);
  expect(names).toEqual(["peer_contacts", "peer_find", "peer_call", "peer_open", "peer_send", "peer_ask_owner", "peer_read"]);
  // What a message turn may use is always loaded: that turn has no tool search.
  expect(peerTools(deps).filter((t) => t.alwaysLoad).map((t) => t.name)).toEqual(["peer_send", "peer_ask_owner", "peer_read"]);
  for (const owner of ["post", "invite", "join", "block", "unlink", "hide"]) expect(names.some((n) => n.includes(owner))).toBe(false);
});

test("open and send tell the manager that the owner's switches may refuse them", () => {
  openPeersDb().close();
  const byName = new Map(peerTools(deps).map((t) => [t.name, t.description]));
  for (const n of ["peer_open", "peer_send"]) expect(byName.get(n)).toContain("The owner can turn manager messages off");
});

test("in a message turn every peer tool but the three, and any other thread, is refused by the server itself", async () => {
  openPeersDb().close();
  const byName = new Map(peerTools(deps).map((t) => [t.name, t]));
  writeMessageLock(deps.managerId, { turn: "t", thread: "ABCDEFGHJKMNPQRS", at: 1, msgs: [] });
  const said = async (name: string, args: Record<string, unknown>) => JSON.stringify((await byName.get(name)!.handler(args)).content);
  for (const [name, args] of [["peer_contacts", {}], ["peer_find", {}], ["peer_call", { to: "x" }], ["peer_open", { to: ["x"], text: "hi" }], ["peer_read", {}], ["peer_send", { thread: "ZZZZZZZZZZZZZZZZ", text: "hi" }], ["peer_ask_owner", { thread: "ZZZZZZZZZZZZZZZZ", ask: "x" }]] as const) {
    expect(await said(name, args)).toContain("answering a message from another device");
  }
  expect(await said("peer_send", { thread: "ABCDEFGHJKMNPQRS", text: "hi" })).toContain("not a manager the host knows"); // past the lock
});

test("a message turn that only reads: the server refuses peer_send, by the lock or by the host's record of Central alone (#326)", async () => {
  openPeersDb().close();
  const thread = "ABCDEFGHJKMNPQRS";
  const lock = { turn: "t", thread, at: 1, msgs: [] };
  const record = (id: string, central?: true) => ({ id, label: `home · ${id}`, cwd: `/w/${id}`, status: "waiting", mode: "chat", ...(central ? { central } : {}) }) as unknown as ManagerRecord;
  saveState({ version: 1, pins: {}, managers: [record("central-1", true), record("web-1")] });
  const said = async (id: string, name: string) => JSON.stringify(await peerTools({ ...deps, managerId: id }).find((t) => t.name === name)!.handler({ thread, text: "hi", ask: "x" }));
  writeMessageLock("central-1", lock); // as a host from before the update writes it
  writeMessageLock("web-1", { ...lock, readOnly: true });
  for (const id of ["central-1", "web-1"]) {
    expect(await said(id, "peer_send")).toContain("Central only reads");
    for (const t of ["peer_read", "peer_ask_owner"]) expect(await said(id, t)).not.toContain("Central only reads");
  }
  writeMessageLock("web-1", lock);
  expect(await said("web-1", "peer_send")).toContain("no such thread"); // any other manager gets past the lock
  dropMessageLock("central-1");
  expect(await said("central-1", "peer_send")).toContain("no such thread"); // a normal turn may write
  for (const id of ["central-1", "web-1"]) dropMessageLock(id);
  saveState({ version: 1, pins: {}, managers: [] });
});

test("a session the host does not know as a manager cannot send or open", async () => {
  openPeersDb().close();
  const byName = new Map(peerTools(deps).map((t) => [t.name, t]));
  const sent = await byName.get("peer_send")!.handler({ thread: "T1", text: "hi" });
  expect(sent.isError).toBe(true);
  expect(JSON.stringify(sent.content)).toContain("not a manager the host knows");
  const opened = await byName.get("peer_open")!.handler({ to: ["a:b"], text: "hi" });
  expect(opened.isError).toBe(true);
});
