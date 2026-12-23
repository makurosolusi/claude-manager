import { afterEach, describe, expect, test } from "bun:test";
import { Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import type { ChatCtx, LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, setBlocked, setPerms } from "../src/peers/peers.contacts.ts";
import { ASK_GAP_MS, DIRECTORY_STALE_MS, syncDirectories, TELL_GAP_MS } from "../src/peers/peers.directory.sync.ts";
import { onDirectoryChange } from "../src/peers/peers.directory.ts";
import { localChat, peersTick } from "../src/peers/peers.host.ts";
import { ensureIdentity, setHiddenProjects } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { acceptDevice, unlinkDevice } from "../src/peers/peers.link.ts";
import { newId, routeMessage } from "../src/peers/peers.thread.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { managerChoices } from "../src/web/lib/workspace.mention.manager.ts";
import type { PeersOverview } from "../src/web/lib/peers.client.ts";
import { call, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// The host gets the managers of linked devices by itself (peers.directory.sync.ts): no test here calls `peers find` or refresh.

useTempHome();
const dirs: string[] = [];
const closers: (() => void)[] = [];
const seams = { ...peersApiDeps };
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); Object.assign(peersApiDeps, seams); });

const mgr = (call: string, device: string, project: string, over: Partial<LocalManager> = {}): LocalManager => ({ id: call, call, label: `${device} · ${project}`, project, status: "waiting", ...over });

interface Host { dev: Device; id: string; ctx: ChatCtx; managers: LocalManager[]; state: { lastSync: number }; sent: () => number }
/** A device as its host runs it, with every message it hands to the relay counted (its receipts are none of ours, and there are none here). */
async function host(name: string, url: string, managers: LocalManager[]): Promise<Host> {
  const dev = await makeDevice(name, url, dirs);
  let sent = 0;
  const counting = (async (input: string, init?: RequestInit) => {
    if (String(input).endsWith("/messages")) sent += (JSON.parse(String(init?.body)) as { messages: unknown[] }).messages.length;
    return fetch(input, init);
  }) as unknown as typeof fetch;
  const h: Host = { dev, id: (await ensureIdentity(dev.dir)).deviceId, ctx: { ...dev.ctx, fetch: counting }, managers, state: { lastSync: Date.now() }, sent: () => sent };
  h.ctx.managers = () => h.managers;
  return h;
}

/** Rounds of both hosts; they do nothing but what the running host does. */
async function rounds(n: number, ...hosts: Host[]): Promise<void> {
  for (let i = 0; i < n; i++) for (const h of hosts) await peersTick(h.ctx, h.state, 0);
}

async function twoHosts() {
  const r = startRelay();
  closers.push(r.close);
  const A = await host("alpha", r.url, [mgr("peacock", "alpha", "shop"), mgr("owl", "alpha", "secret")]);
  const B = await host("beta", r.url, [mgr("rusa", "beta", "web")]);
  return { A, B, relay: r };
}
/** Linked by an invite of A. */
async function linked(mine: boolean) {
  const s = await twoHosts();
  await joinLink(s.B.dev.ctx, s.B.dev.db, (await createInvite(s.A.dev.ctx, s.A.dev.db, mine ? "mine" : "contact")).link, { mine });
  return s;
}
/** B joined A as a friend under a version up to 3.31.1 and still waits for A's Accept. */
async function waiting() {
  const s = await linked(false);
  await pollOnce(s.A.dev.ctx, s.A.dev.db);
  s.A.dev.db.run("UPDATE contacts SET state = 'pending'");
  return s;
}

/** What the page on `h` offers after an "@". */
async function atMenu(h: Host): Promise<string[]> {
  peersApiDeps.ctx = () => h.dev.ctx;
  peersApiDeps.managers = () => h.managers;
  const res = await call(req("GET", "/api/peers", undefined, { "x-cm-token": TOKEN }));
  expect(res.status).toBe(200);
  const o = res.body as unknown as PeersOverview;
  return managerChoices({ ...o, me: { ...o.me, projects: [] } }).map((c) => `${c.name} ${c.waiting ?? c.project}`).sort();
}

describe("a linked device's managers come by themselves", () => {
  test("a friend's join alone fills both menus", async () => {
    const { A, B } = await linked(false);
    await rounds(3, A, B);
    expect([await atMenu(A), await atMenu(B)]).toEqual([["Rusa web"], ["Owl secret", "Peacock shop"]]);
  });

  test("a friend pending from before: after accept each side's @ has the other's managers, hidden projects left out", async () => {
    const { A, B } = await waiting();
    await setHiddenProjects(["secret"], A.dev.dir);
    let changes = 0;
    closers.push(onDirectoryChange(() => { changes++; }));
    await rounds(3, A, B);
    expect(await atMenu(A)).toEqual([]); // pending: not offered, not asked
    expect(A.sent()).toBe(0);
    expect(await atMenu(B)).toEqual(["alpha Getting its managers…"]);
    acceptDevice(A.dev.db, B.id);
    await rounds(3, A, B);
    expect(await atMenu(A)).toEqual(["Rusa web"]);
    expect(await atMenu(B)).toEqual(["Peacock shop"]);
    expect(changes).toBe(2);
  });

  test("own devices need no accept, and an accept is acted on by the local round while the poll waits", async () => {
    const own = await linked(true);
    await rounds(3, own.A, own.B);
    expect([await atMenu(own.A), await atMenu(own.B)]).toEqual([["Rusa web"], ["Owl secret", "Peacock shop"]]);
    const friend = await waiting();
    acceptDevice(friend.A.dev.db, friend.B.id);
    await localChat(friend.A.ctx);
    expect(friend.A.sent()).toBe(1);
  });

  test("no storm: a link costs four messages, then nothing", async () => {
    const { A, B } = await linked(true);
    await rounds(20, A, B);
    expect([A.sent(), B.sent()]).toEqual([2, 2]); // each asks once and answers once
    await Promise.all([localChat(A.ctx), localChat(A.ctx), rounds(1, A)]); // rounds at once
    expect(A.sent()).toBe(2);
  });

  test("a device that is away gets one question, and answers it when it is back", async () => {
    const { A, B } = await linked(true);
    await rounds(1, A); // B's host is down from here on
    const day = 24 * 3_600_000;
    for (let i = 1; i <= 10; i++) await syncDirectories(A.ctx, A.dev.db, Date.now() + (i * day) / 2);
    expect(A.sent()).toBe(1);
    A.dev.db.query("UPDATE contacts SET last_seen = ?").run(Date.now() - 3_600_000);
    expect(await atMenu(A)).toEqual(["beta Offline: its managers show when it is back"]);
    await rounds(3, B, A);
    expect(await atMenu(A)).toEqual(["Rusa web"]);
  });

  test("a relay that is down keeps one question in the outbox", async () => {
    const { A, B } = await linked(true);
    await pollOnce(A.ctx, A.dev.db);
    const down: ChatCtx = { ...A.ctx, url: "http://127.0.0.1:1" };
    for (let i = 0; i < 5; i++) await syncDirectories(down, A.dev.db, Date.now() + i * ASK_GAP_MS);
    expect(A.dev.db.query("SELECT COUNT(*) AS n FROM outbox").get()).toEqual({ n: 1 });
    await rounds(3, A, B);
    expect(await atMenu(A)).toEqual(["Rusa web"]);
  });

  test("a device that is there but does not answer is asked with growing gaps", async () => {
    const { A, B } = await linked(true);
    await rounds(1, A);
    const t0 = Date.now();
    const ask = async (after: number) => {
      A.dev.db.query("UPDATE contacts SET last_seen = ? WHERE device_id = ?").run(t0 + after, B.id);
      return syncDirectories(A.ctx, A.dev.db, t0 + after);
    };
    const got: number[] = [];
    for (let gap = 1; gap <= 16; gap++) got.push(await ask(gap * ASK_GAP_MS + 1000));
    expect(got.flatMap((n, i) => (n ? [i + 1] : []))).toEqual([1, 3, 7, 15]);
  });

  test("an old list is asked for again, also one an older version stored", async () => {
    const { A, B } = await linked(true);
    await rounds(3, A, B);
    expect(await syncDirectories(A.ctx, A.dev.db, Date.now() + DIRECTORY_STALE_MS - 60_000)).toBe(0);
    expect(await syncDirectories(A.ctx, A.dev.db, Date.now() + DIRECTORY_STALE_MS + 60_000)).toBe(1);
    B.dev.db.run("UPDATE contacts SET dir_json = json_remove(dir_json, '$.at')"); // as 3.31 left it: no time, and nothing kept about asking
    B.dev.db.run("DELETE FROM meta WHERE key LIKE 'dir-sync:%' OR key LIKE 'dir-asked-us:%'");
    expect(await syncDirectories(B.ctx, B.dev.db)).toBe(2); // the question, and its own list for a contact that may never ask
    expect(await syncDirectories(B.ctx, B.dev.db)).toBe(0);
  });

  test("its first message, not only a link, gets a device asked soon", async () => {
    const { A, B } = await linked(true);
    await pollOnce(A.ctx, A.dev.db);
    const old = Date.now() - ASK_GAP_MS - 1000;
    A.dev.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`dir-sync:${B.id}`, JSON.stringify({ asked: old, tries: 9 }));
    expect(await syncDirectories(A.ctx, A.dev.db)).toBe(0);
    const id = newId(), from = { handle: `${B.id}/web`, name: "Rusa" };
    routeMessage(A.dev.db, A.id, B.id, { v: 1, k: "msg", id, thread: newId(), members: [from.handle, `${A.id}/shop`], from, text: "hello" });
    expect(await syncDirectories({ ...A.ctx, managers: undefined }, A.dev.db)).toBe(1);
  });

  test("blocked and pending contacts are neither asked nor told", async () => {
    const { A, B } = await waiting();
    await rounds(3, A, B);
    expect(getContact(A.dev.db, B.id)?.state).toBe("pending");
    acceptDevice(A.dev.db, B.id);
    setBlocked(A.dev.db, B.id, true);
    A.managers = [];
    for (const later of [0, DIRECTORY_STALE_MS * 2]) expect(await syncDirectories(A.ctx, A.dev.db, Date.now() + later)).toBe(0);
    expect(A.sent()).toBe(0);
  });
});

test("every open page hears of a changed list once, however many feeds carry it", () => {
  const subscribers = new Subscribers();
  const got: unknown[] = [];
  const socket = { readyState: 1, data: { hello: true, subs: new Set<string>(), deviceId: null }, send: (s: string) => got.push(JSON.parse(s)), getBufferedAmount: () => 0, close: () => undefined } as unknown as Ws;
  const feeds = createFeeds({ voiceTo: () => [socket], subscribe: (id, onEvent) => subscribers.add(id, onEvent as (e: HostEvent) => void) });
  feeds.watchVoice(socket);
  for (const id of ["1", "1", "2"]) subscribers.emit({ type: "peerDirectory", id });
  expect(got).toEqual([{ type: "peerDirectory", id: "1" }, { type: "peerDirectory", id: "2" }]);
  feeds.stop();
});

describe("a change of our own managers is told", () => {
  test("new, renamed, ended and hidden reach the other side without a question; working and waiting do not travel", async () => {
    const { A, B } = await linked(true);
    await rounds(3, A, B);
    const asked = B.sent();
    let at = Date.now();
    const tell = async () => { at += TELL_GAP_MS + 1; const n = await syncDirectories(A.ctx, A.dev.db, at); await rounds(1, B); return n; };
    A.managers = A.managers.map((m) => ({ ...m, status: "working", task: "something else" }));
    expect(await tell()).toBe(0);
    A.managers = [...A.managers, mgr("kambing", "alpha", "docs")];
    expect(await syncDirectories(A.ctx, A.dev.db)).toBe(0); // too soon after the last list
    expect(await tell()).toBe(1);
    expect(await atMenu(B)).toEqual(["Kambing docs", "Owl secret", "Peacock shop"]);
    A.managers = A.managers.map((m) => (m.call === "kambing" ? { ...m, call: "badak" } : m.call === "peacock" ? { ...m, status: "exited" } : m));
    expect(await tell()).toBe(1);
    expect(await atMenu(B)).toEqual(["Badak docs", "Owl secret"]);
    await setHiddenProjects(["secret"], A.dev.dir);
    expect(await tell()).toBe(1);
    expect(await atMenu(B)).toEqual(["Badak docs"]);
    setPerms(A.dev.db, B.id, { deny: ["docs"] });
    expect(await tell()).toBe(1);
    expect(await atMenu(B)).toEqual([]);
    expect(await tell()).toBe(0);
    expect(B.sent()).toBe(asked); // being told never leads to a question or an answer
  });

  test("a device that is away is told once it is back, not once per change", async () => {
    const { A, B } = await linked(true);
    await rounds(3, A, B);
    let at = Date.now() + DIRECTORY_STALE_MS / 2;
    for (let i = 1; i <= 6; i++) {
      A.managers = [mgr(`m${"abcdef"[i - 1]}`, "alpha", "shop")];
      expect(await syncDirectories(A.ctx, A.dev.db, (at += TELL_GAP_MS * 2))).toBe(0);
    }
    A.dev.db.query("UPDATE contacts SET last_seen = ?").run(at); // the relay saw it
    expect(await syncDirectories(A.ctx, A.dev.db, at)).toBe(1);
    await rounds(1, B);
    expect(await atMenu(B)).toEqual(["Mf shop"]);
  });

  test("Central is not in a friend's list, and is in an own device's", async () => {
    for (const mine of [true, false]) {
      const { A, B } = await linked(mine);
      A.managers = [mgr("central", "alpha", "home", { central: true }), mgr("rusa", "alpha", "shop")];
      await rounds(3, A, B);
      expect(await atMenu(B)).toEqual(mine ? ["Central home", "Rusa shop"] : ["Rusa shop"]);
    }
  });

  test("unlinked and linked again starts anew", async () => {
    const { A, B } = await linked(true);
    await rounds(3, A, B);
    await unlinkDevice(A.ctx, A.dev.db, B.id);
    await unlinkDevice(B.ctx, B.dev.db, A.id);
    await joinLink(B.dev.ctx, B.dev.db, (await createInvite(A.dev.ctx, A.dev.db, "mine")).link, { mine: true });
    await rounds(3, A, B);
    expect([await atMenu(A), await atMenu(B)]).toEqual([["Rusa web"], ["Owl secret", "Peacock shop"]]);
  });
});
