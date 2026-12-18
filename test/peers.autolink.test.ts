import { afterEach, describe, expect, test } from "bun:test";
import { unlinkDevice } from "../src/peers/peers.link.ts";
import { autolinkStatus, createAutoLinker, RETRY_MAX_MS, RETRY_MS } from "../src/nodes/nodes.autolink.ts";
import { sshArgv, type RunSsh, type SshResult } from "../src/nodes/nodes.ssh.ts";
import { getContact, listContacts } from "../src/peers/peers.contacts.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "", timedOut: false, authFailed: false });

async function setup() {
  const relay = startRelay();
  closers.push(relay.close);
  const laptop = await makeDevice("laptop", relay.url, dirs);
  const node = await makeDevice("node1", relay.url, dirs);
  const nodeId = (await ensureIdentity(node.dir)).deviceId;
  const calls: string[][] = [];
  let down = false;
  /** The node's side of ssh: what `claude-manager peers whoami|invite --json` would print there. */
  const ssh: RunSsh = async (_alias, remote) => {
    calls.push(remote);
    if (down) return { ...ok(""), code: 255, stderr: "ssh: connect to host node1 port 22: Connection refused\nmore" };
    if (remote[1] === "whoami") return ok(JSON.stringify({ deviceId: nodeId, name: "node1" }));
    return ok(JSON.stringify(await createInvite(node.ctx, node.db, "mine")));
  };
  return { laptop, node, nodeId, calls, ssh, setDown: (v: boolean) => { down = v; } };
}

describe("node auto-link", () => {
  test("a node becomes a mine contact on both sides, with no setup", async () => {
    const s = await setup();
    const log: string[] = [];
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: (l) => log.push(l) }).link([{ name: "n1", alias: "node1" }]);
    expect(log).toEqual([]);
    expect(getContact(s.laptop.db, s.nodeId)).toMatchObject({ trust: "mine", name: "node1" });
    expect(s.calls.map((c) => c.slice(0, 3))).toEqual([["peers", "whoami", "--json"], ["peers", "invite", "--mine"]]);
    await pollOnce(s.node.ctx, s.node.db); // the node's host reads the join answer
    expect(listContacts(s.node.db).map((c) => c.trust)).toEqual(["mine"]);
  });

  test("it is idempotent: a linked node is not linked again, in this process or after a restart", async () => {
    const s = await setup();
    const linker = createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} });
    await linker.link([{ name: "n1", alias: "node1" }]);
    s.calls.length = 0;
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(s.calls).toEqual([]);
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    expect(s.calls.map((c) => c[1])).toEqual(["whoami"]); // already a contact: no second invite
    expect(listContacts(s.laptop.db)).toHaveLength(1);
  });

  test("a failure only logs a warning, is not retried at once, and works once the node is back", async () => {
    const s = await setup();
    const log: string[] = [];
    let now = 1_000;
    const linker = createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: (l) => log.push(l), now: () => now });
    s.setDown(true);
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("node n1");
    expect(log[0]).toContain("Connection refused");
    expect(log[0]).not.toContain("more");
    s.setDown(false);
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(s.calls).toHaveLength(1); // inside the retry gap: nothing asked
    now += RETRY_MS;
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(getContact(s.laptop.db, s.nodeId)?.trust).toBe("mine");
  });

  test("an invite from another device than the node's own is refused, and its code is not logged", async () => {
    const s = await setup();
    const stranger = await makeDevice("stranger", s.laptop.ctx.url!, dirs);
    const strangerLink = (await createInvite(stranger.ctx, stranger.db, "mine")).link;
    const log: string[] = [];
    const ssh: RunSsh = async (_a, remote) => (remote[1] === "whoami" ? ok(JSON.stringify({ deviceId: s.nodeId })) : ok(JSON.stringify({ link: strangerLink })));
    await createAutoLinker({ ssh, ctx: s.laptop.ctx, log: (l) => log.push(l) }).link([{ name: "n1", alias: "node1" }]);
    expect(listContacts(s.laptop.db)).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("another device");
    expect(log[0]).not.toContain(strangerLink.split(":")[1]!.split("-")[1]!);
  });

  test("a node the owner unlinked is not linked again by a fresh linker (a host restart)", async () => {
    const s = await setup();
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    expect(getContact(s.laptop.db, s.nodeId)).not.toBeNull();
    await unlinkDevice(s.laptop.ctx, s.laptop.db, s.nodeId);
    expect(listContacts(s.laptop.db)).toEqual([]);
    s.calls.length = 0;
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    expect(s.calls.map((c) => c[1])).toEqual(["whoami"]); // asked who it is, never for an invite
    expect(listContacts(s.laptop.db)).toEqual([]);
  });

  test("the retry gap doubles after each failure and stops at the cap", async () => {
    const s = await setup();
    let now = 0;
    s.setDown(true);
    const linker = createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {}, now: () => now });
    const nodes = [{ name: "n1", alias: "node1" }];
    let gap = RETRY_MS;
    for (let i = 0; i < 6; i++) {
      s.calls.length = 0;
      await linker.link(nodes);
      expect(s.calls).toHaveLength(1);
      now += gap - 1;
      await linker.link(nodes);
      expect(s.calls).toHaveLength(1); // still inside the gap
      now += 1;
      gap = Math.min(gap * 2, RETRY_MAX_MS);
    }
    expect(gap).toBe(RETRY_MAX_MS);
  });

  test("every attempt writes the autolink:<node> meta row: the failure with its retry time, then the success", async () => {
    const s = await setup();
    let now = 5_000;
    const linker = createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {}, now: () => now });
    s.setDown(true);
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(autolinkStatus(s.laptop.db, "n1")).toEqual({ at: 5_000, ok: false, reason: "ssh: connect to host node1 port 22: Connection refused", retryAt: 5_000 + RETRY_MS });
    s.setDown(false);
    now += RETRY_MS;
    await linker.link([{ name: "n1", alias: "node1" }]);
    expect(autolinkStatus(s.laptop.db, "n1")).toEqual({ at: 5_000 + RETRY_MS, ok: true, reason: null, retryAt: null });
    expect(autolinkStatus(s.laptop.db, "other")).toBeNull();
  });

  test("an unlinked node is recorded as left alone, not as linked", async () => {
    const s = await setup();
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    await unlinkDevice(s.laptop.ctx, s.laptop.db, s.nodeId);
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    expect(autolinkStatus(s.laptop.db, "n1")).toMatchObject({ ok: false, reason: "you unlinked it", retryAt: null });
  });

  test("a node already linked as a friend is recorded as not linked as your device", async () => {
    const s = await setup();
    await joinLink(s.laptop.ctx, s.laptop.db, (await createInvite(s.node.ctx, s.node.db)).link); // linked by hand, as a friend
    await createAutoLinker({ ssh: s.ssh, ctx: s.laptop.ctx, log: () => {} }).link([{ name: "n1", alias: "node1" }]);
    expect(getContact(s.laptop.db, s.nodeId)?.trust).toBe("contact");
    expect(autolinkStatus(s.laptop.db, "n1")).toMatchObject({ ok: false, reason: "already linked as a friend, not as your device", retryAt: null });
  });

  test("a node that answers something else than JSON is a warning, not a crash", async () => {
    const s = await setup();
    const log: string[] = [];
    await createAutoLinker({ ssh: async () => ok("Unknown command: peers"), ctx: s.laptop.ctx, log: (l) => log.push(l) }).link([{ name: "old", alias: "old-1" }]);
    expect(log[0]).toContain("not JSON");
    expect(listContacts(s.laptop.db)).toEqual([]);
  });
});

describe("ssh argv", () => {
  test("peers invite runs as the owner, other peers calls keep the agent guard", () => {
    const cmd = (remote: string[]) => sshArgv("node1", remote).at(-1)!;
    expect(cmd(["peers", "invite", "--mine", "--json"])).not.toContain("CLAUDECODE");
    expect(cmd(["peers", "whoami", "--json"])).toContain("CLAUDECODE=1");
    expect(cmd(["nodes", "join"])).not.toContain("CLAUDECODE");
  });
});
