import { expect, test } from "bun:test";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { peerTools } from "../src/peers/peers.mcp.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const deps = { managerId: "not-a-host-manager", call: async () => ({}), loadConfig: async () => ({}) as never };

test("no tools until peers is in use on this device", () => {
  expect(peerTools(deps)).toEqual([]);
});

test("a manager gets contacts, find, call, open, send and read, and nothing that posts as a person or links devices", () => {
  openPeersDb().close(); // peers is now in use here
  const names = peerTools(deps).map((t) => t.name);
  expect(names).toEqual(["peer_contacts", "peer_find", "peer_call", "peer_open", "peer_send", "peer_read"]);
  for (const owner of ["post", "invite", "join", "block", "unlink", "hide"]) expect(names.some((n) => n.includes(owner))).toBe(false);
});

test("open and send tell the manager that the owner's switches may refuse them", () => {
  openPeersDb().close();
  const byName = new Map(peerTools(deps).map((t) => [t.name, t.description]));
  for (const n of ["peer_open", "peer_send"]) expect(byName.get(n)).toContain("The owner can turn manager messages off");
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
