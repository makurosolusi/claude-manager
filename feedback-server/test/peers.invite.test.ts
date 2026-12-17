import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { makeServer } from "./helpers.ts";
import type { RelayLimits } from "../src/peers.config.ts";
import { TestDevice } from "./peers.helpers.ts";

const servers: ReturnType<typeof makeServer>[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function setup(relay: Partial<RelayLimits> = {}) {
  const s = makeServer({}, relay);
  servers.push(s);
  const a = await TestDevice.create(s, "alpha");
  const b = await TestDevice.create(s, "beta");
  await a.register();
  await b.register();
  return { s, a, b };
}

describe("invites", () => {
  test("single use: the second accept fails, and the secret is never stored", async () => {
    const { s, a, b } = await setup();
    const c = await TestDevice.create(s, "gamma");
    await c.register();
    const secret = "one-time-secret-123";
    expect((await a.call("POST", "/v1/peers/invites", { secretHash: sha(secret), card: "sealed" })).status).toBe(200);
    const ok = await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: b.proof(a.id, secret) });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ card: "sealed", device: { id: a.id, name: "alpha", signPub: a.signPub, boxPub: a.boxPub, boxSig: await a.boxSig() } });
    expect((await c.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: c.proof(a.id, secret) })).body.code).toBe("invalid-invite");
    expect(JSON.stringify(s.db.query("SELECT * FROM peer_invite").all())).not.toContain(secret);
    expect((await a.call("GET", "/v1/peers/links")).body.links).toHaveLength(1);
  });

  test("a wrong secret, the wrong inviter, your own invite and an expired invite are refused", async () => {
    const { s, a, b } = await setup();
    const secret = "another-secret-456";
    await a.call("POST", "/v1/peers/invites", { secretHash: sha(secret), card: "sealed" });
    expect((await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: b.proof(a.id, "wrong-secret-000") })).status).toBe(404);
    expect((await b.call("POST", "/v1/peers/invites/accept", { inviter: b.id, proof: b.proof(b.id, secret) })).status).toBe(404);
    expect((await a.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: a.proof(a.id, secret) })).status).toBe(404);
    // A proof made for another acceptor does not work for this one (it is bound to both ids).
    expect((await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: a.proof(a.id, secret) })).status).toBe(404);
    expect((await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, secret })).status).toBe(400); // the raw secret is not an accepted form
    s.db.query("UPDATE peer_invite SET expires_at = ?").run(Date.now() - 1);
    expect((await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: b.proof(a.id, secret) })).status).toBe(404);
    expect((await b.call("GET", "/v1/peers/links")).body.links).toEqual([]);
  });

  test("failed accepts are limited per address, open invites per device", async () => {
    const { s, a, b } = await setup({ acceptFailPerIpPerHour: 2 });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: b.proof(a.id, `guess-number-${i}`) })).status);
    expect(codes).toEqual([404, 404, 429]);
    s.cfg.relay.invitesMax = 2;
    const mk = (i: number) => a.call("POST", "/v1/peers/invites", { secretHash: sha(`s${i}`), card: "c" });
    expect([(await mk(1)).status, (await mk(2)).status, (await mk(3)).status]).toEqual([200, 200, 429]);
    expect((await a.call("POST", "/v1/peers/invites", { secretHash: "nothex", card: "c" })).status).toBe(400);
  });
});

describe("migration v7", () => {
  test("a 0.5.0 database keeps its data, gains only new tables, and an older binary's tables are untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-v7-"));
    dirs.push(dir);
    const first = openDb(dir);
    first.query("INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,created_at,updated_at) VALUES ('bug','keep','b','1','x','phone','fp-keep-12345',1,1)").run();
    first.close();
    const before = tables(dir);
    // Put it back to v6: drop the relay tables, as a 0.5.0 database has none.
    const raw = new Database(join(dir, "feedback.db"));
    raw.exec("DROP TABLE peer_device; DROP TABLE peer_link; DROP TABLE peer_invite; DROP TABLE peer_block; DROP TABLE peer_msg; PRAGMA user_version = 6;");
    raw.close();
    expect(tables(dir).some((t) => t.startsWith("peer_"))).toBe(false);

    const db = openDb(dir);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(7);
    expect(db.query("SELECT title FROM feedback").all()).toEqual([{ title: "keep" }]);
    db.close();
    expect(tables(dir)).toEqual(before);
    expect(tables(dir).filter((t) => t.startsWith("peer_") && !t.startsWith("peer_msg_") && !t.startsWith("peer_invite_")).sort()).toEqual(["peer_block", "peer_device", "peer_invite", "peer_link", "peer_msg"]);
    // Rollback is safe: the relay tables are separate, and the old binary never reads them.
    const old = new Database(join(dir, "feedback.db"));
    expect(old.query("SELECT title FROM feedback").all()).toEqual([{ title: "keep" }]);
    old.close();
  });
});

function tables(dir: string): string[] {
  const raw = new Database(join(dir, "feedback.db"), { readonly: true });
  const names = (raw.query("SELECT name FROM sqlite_master ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  raw.close();
  return names;
}
