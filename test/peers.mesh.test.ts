import { afterEach, describe, expect, test } from "bun:test";
import { getContact, listContacts, saveContact, setBlocked } from "../src/peers/peers.contacts.ts";
import { sign } from "../src/peers/peers.crypto.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, INVITE_TTL_MS, joinLink } from "../src/peers/peers.invite.ts";
import { acceptDevice, unlinkDevice } from "../src/peers/peers.link.ts";
import { expireMesh, ROSTER_SKEW_MS, sendRosters } from "../src/peers/peers.mesh.ts";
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
    const links = relay.server.db.query("SELECT a, b FROM peer_link").all() as { a: string; b: string }[];
    expect(links.filter((l) => l.a === stranger.id || l.b === stranger.id)).toEqual([]); // the relay link the stranger's accept made is removed
  });

  test("an expired mesh invite is dropped, and the pair may be invited afresh", async () => {
    const { b, lo, hi } = await chain();
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now()));
    await pollOnce(lo.ctx, lo.db);
    const old = lo.db.query("SELECT id, secret FROM invites WHERE used_at IS NULL").get() as { id: string; secret: string };
    expireMesh(lo.db, Date.now() + INVITE_TTL_MS + 1);
    expect(lo.db.query("SELECT 1 FROM invites WHERE id = ?").get(old.id)).toBeNull();
    await joinLink(hi.ctx, hi.db, `cm-link:${lo.id}-${old.secret}`, { mine: true }); // the relay still holds it; this device no longer does
    await pollOnce(lo.ctx, lo.db);
    expect(getContact(lo.db, hi.id)).toBeNull();
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now() + 1));
    await pollOnce(lo.ctx, lo.db);
    expect(count(lo, "SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL")).toBe(1);
  });
});

/** A roster `from` sends `to`, signed over `signedTo` (the real receiver unless a forgery is wanted). */
async function roster(from: Dev, to: Dev, ids: string[], at: number, signedTo = to.id): Promise<string> {
  const sig = await sign(await ensureIdentity(from.dir), `v1|roster|${from.id}|${signedTo}|${at}|${ids.join(",")}`);
  return JSON.stringify({ v: 1, k: "roster", at, ids, sig });
}

describe("rosters are refused when forged or replayed", () => {
  test("a roster whose signature does not hold makes no invite", async () => {
    const { b, lo, hi } = await chain();
    const before = invites(lo);
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now(), b.id)); // signed for another receiver
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before);
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now() + 1)); // the same, signed right
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before + 1);
  });

  test("a replayed or stale roster makes no new invite", async () => {
    const { b, lo, hi } = await chain();
    const before = invites(lo);
    const at = Date.now();
    const text = await roster(b, lo, [hi.id], at);
    await sendTo(b.ctx, b.db, lo.id, text);
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before + 1);
    expireMesh(lo.db, Date.now() + INVITE_TTL_MS + 1); // the invite is gone: only the replay check stands in the way now
    expect(invites(lo)).toBe(before);
    await sendTo(b.ctx, b.db, lo.id, text); // the same roster again
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before);
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now() - ROSTER_SKEW_MS - 60_000)); // old, but never read
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now() + ROSTER_SKEW_MS + 60_000)); // from the future
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before);
    await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], at + 1)); // a fresh one is read
    await pollOnce(lo.ctx, lo.db);
    expect(invites(lo)).toBe(before + 1);
  });
});

/** Stores `other` on `d` as a friend in `kind`: active, pending, or blocked. */
async function knownAs(d: Dev, other: Dev, kind: "friend" | "pending" | "blocked"): Promise<void> {
  const me = await ensureIdentity(other.dir);
  saveContact(d.db, { deviceId: other.id, name: other.name, signPub: me.signPub, boxPub: me.boxPub, trust: "contact", state: kind === "pending" ? "pending" : "active" });
  if (kind === "blocked") setBlocked(d.db, other.id, true);
}

describe("a device known in another trust is never made one of yours", () => {
  for (const kind of ["friend", "pending", "blocked"] as const) {
    test(`a ${kind} named in a roster is not invited`, async () => {
      const { b, lo, hi } = await chain();
      await knownAs(lo, hi, kind);
      const before = invites(lo);
      await sendTo(b.ctx, b.db, lo.id, await roster(b, lo, [hi.id], Date.now()));
      await pollOnce(lo.ctx, lo.db);
      expect(invites(lo)).toBe(before);
    });

    test(`a ${kind} named as the inviter of an intro is not joined`, async () => {
      const { a, b, c } = await chain();
      await knownAs(c, a, kind);
      const link = (await createInvite(a.ctx, a.db, "mine")).link;
      await sendTo(b.ctx, b.db, c.id, JSON.stringify({ v: 1, k: "intro", for: c.id, inviter: a.id, link }));
      await pollOnce(c.ctx, c.db);
      expect(getContact(c.db, a.id)).toMatchObject({ trust: "contact", state: kind === "pending" ? "pending" : "active", blocked: kind === "blocked" });
      expect((await pollOnce(a.ctx, a.db)).received).toBe(0); // no join answer reached the inviter
    });
  }

  test("an intro is never forwarded to a friend", async () => {
    const { relay, a, b } = await chain();
    const f = await device("friend", relay.url);
    await befriend(b, f);
    const link = (await createInvite(a.ctx, a.db, "mine")).link;
    await sendTo(a.ctx, a.db, b.id, JSON.stringify({ v: 1, k: "intro", for: f.id, link }));
    await pollOnce(b.ctx, b.db);
    expect((await pollOnce(f.ctx, f.db)).received).toBe(0);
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
