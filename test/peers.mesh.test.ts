import { afterEach, describe, expect, test } from "bun:test";
import { getContact, listContacts } from "../src/peers/peers.contacts.ts";
import { sign } from "../src/peers/peers.crypto.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { acceptDevice, unlinkDevice } from "../src/peers/peers.link.ts";
import { sendRosters } from "../src/peers/peers.mesh.ts";
import { sendTo } from "../src/peers/peers.send.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

type Dev = Device & { id: string };
const count = (d: Dev, sql: string) => (d.db.query(sql).get() as { n: number }).n;
const invites = (d: Dev) => count(d, "SELECT COUNT(*) AS n FROM invites");
const stored = (d: Dev) => count(d, "SELECT COUNT(*) AS n FROM messages");

async function device(name: string, url: string): Promise<Dev> {
  const d = await makeDevice(name, url, dirs);
  return { ...d, id: (await ensureIdentity(d.dir)).deviceId };
}

/** Links `a` and `b` as own devices, the way `peers invite --mine` and `join --mine` do. */
async function own(a: Dev, b: Dev): Promise<void> {
  await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db, "mine")).link, { mine: true });
  await pollOnce(a.ctx, a.db);
}

/** Links `friend` to `a` as a friend the owner of `a` accepted. */
async function befriend(a: Dev, friend: Dev): Promise<void> {
  await joinLink(friend.ctx, friend.db, (await createInvite(a.ctx, a.db)).link);
  await pollOnce(a.ctx, a.db);
  acceptDevice(a.db, friend.id);
}

/** Every device reads its inbox, `rounds` times over (an intro takes three hops, the join answer a fourth). */
async function pollAll(devs: Dev[], rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) for (const d of devs) await pollOnce(d.ctx, d.db);
}

async function chain() {
  const relay = startRelay();
  closers.push(relay.close);
  const a = await device("alpha", relay.url);
  const b = await device("beta", relay.url);
  const c = await device("gamma", relay.url);
  await own(a, b);
  await own(b, c);
  const [lo, hi] = a.id < c.id ? [a, c] : [c, a];
  return { relay, a, b, c, lo, hi };
}

describe("own devices link through a device they share", () => {
  test("A-B and B-C linked: A and C link via B as own devices, with one invite made", async () => {
    const { a, b, c, lo, hi } = await chain();
    const before = invites(lo) + invites(hi);
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db);
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db); // a second sync before anyone read: still one invite
    await pollAll([a, b, c]);
    expect(getContact(a.db, c.id)).toMatchObject({ trust: "mine", state: "active", via: b.id });
    expect(getContact(c.db, a.id)).toMatchObject({ trust: "mine", state: "active", via: b.id });
    expect(invites(lo) + invites(hi)).toBe(before + 1);
    expect(stored(a) + stored(b) + stored(c)).toBe(0); // rosters and intros are never stored as chat
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db); // all linked now: nothing more happens
    await pollAll([a, b, c]);
    expect(invites(lo) + invites(hi)).toBe(before + 1);
    expect(listContacts(b.db)).toHaveLength(2);
  });

  test("a forwarded mesh invite admits only the device it was made for", async () => {
    const { relay, a, b, c, lo } = await chain();
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db);
    await pollOnce(lo.ctx, lo.db); // lo reads B's roster and makes the invite
    const secret = (lo.db.query("SELECT secret FROM invites WHERE used_at IS NULL").get() as { secret: string }).secret;
    const stranger = await device("stranger", relay.url);
    const logs: string[] = [];
    await joinLink(stranger.ctx, stranger.db, `cm-link:${lo.id}-${secret}`, { mine: true });
    await pollOnce({ ...lo.ctx, log: (l) => logs.push(l) }, lo.db);
    expect(getContact(lo.db, stranger.id)).toBeNull();
    expect(logs.join("\n")).toContain("made for another of your devices");
  });
});

describe("only own devices are heard", () => {
  test("a friend's roster or intro is ignored and nothing goes back", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    const a = await device("alpha", relay.url);
    const b = await device("beta", relay.url);
    const f = await device("friend", relay.url);
    await own(a, b);
    await befriend(a, f);
    const fMe = await ensureIdentity(f.dir);
    const ids = ["ZZZZZZZZZZZZZZZZ"]; // larger than any id a: a would invite it if an own device sent this
    const at = Date.now();
    await sendTo(f.ctx, f.db, a.id, JSON.stringify({ v: 1, k: "roster", at, ids, sig: await sign(fMe, `v1|roster|${f.id}|${a.id}|${at}|${ids.join(",")}`) }));
    const fLink = (await createInvite(f.ctx, f.db, "mine")).link;
    await sendTo(f.ctx, f.db, a.id, JSON.stringify({ v: 1, k: "intro", for: b.id, link: fLink })); // "forward this to your device B"
    await sendTo(f.ctx, f.db, a.id, JSON.stringify({ v: 1, k: "intro", for: a.id, inviter: f.id, link: fLink })); // "join me as yours"
    const invitesBefore = invites(a);
    const got = await pollOnce(a.ctx, a.db);
    expect(got).toMatchObject({ received: 3, stored: 0, dropped: 3 });
    expect(invites(a)).toBe(invitesBefore);
    expect(getContact(a.db, f.id)?.trust).toBe("contact");
    expect((await pollOnce(b.ctx, b.db)).received).toBe(0); // nothing forwarded
    expect((await pollOnce(f.ctx, f.db)).received).toBe(0); // nothing sent back
  });

  test("an intro naming a different inviter than the link's is refused, by the forwarder and by the target", async () => {
    const { relay, a, b, c } = await chain();
    const stranger = await device("stranger", relay.url);
    const strangerLink = (await createInvite(stranger.ctx, stranger.db, "mine")).link;
    await sendTo(a.ctx, a.db, b.id, JSON.stringify({ v: 1, k: "intro", for: c.id, link: strangerLink })); // A passes on someone else's link
    await pollOnce(b.ctx, b.db);
    expect((await pollOnce(c.ctx, c.db)).received).toBe(0); // B did not forward it
    await sendTo(b.ctx, b.db, c.id, JSON.stringify({ v: 1, k: "intro", for: c.id, inviter: a.id, link: strangerLink })); // B names A, the link is the stranger's
    await pollOnce(c.ctx, c.db);
    expect(getContact(c.db, stranger.id)).toBeNull();
    expect(getContact(c.db, a.id)).toBeNull();
    expect(listContacts(c.db).map((x) => x.deviceId)).toEqual([b.id]);
  });
});

describe("the owner's unlink holds", () => {
  test("a device the owner unlinked is not linked again by the mesh", async () => {
    const { a, b, c, lo, hi } = await chain();
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db);
    await pollAll([a, b, c]);
    expect(getContact(lo.db, hi.id)).not.toBeNull();
    await unlinkDevice(lo.ctx, lo.db, hi.id);
    await unlinkDevice(hi.ctx, hi.db, lo.id);
    const before = invites(lo);
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db);
    await pollAll([a, b, c]);
    expect(getContact(lo.db, hi.id)).toBeNull();
    expect(getContact(hi.db, lo.id)).toBeNull();
    expect(invites(lo)).toBe(before); // the smaller id did not invite the device its owner unlinked
    // Even when the other side invites (its owner relinked by hand elsewhere), the unlinked target refuses the intro.
    lo.db.query("DELETE FROM meta WHERE key = ?").run(`unlinked:${hi.id}`);
    for (const d of [a, b, c]) await sendRosters(d.ctx, d.db);
    await pollAll([a, b, c]);
    expect(invites(lo)).toBe(before + 1);
    expect(getContact(hi.db, lo.id)).toBeNull();
    expect(getContact(lo.db, hi.id)).toBeNull();
  });
});
