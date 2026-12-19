import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyOutboxByDevice, openPeersDb, peersDbPath } from "../src/peers/peers.db.ts";
import { flushOutbox, sendTo } from "../src/peers/peers.send.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";

// The outbox is keyed by (message id, device): one thread message queued for two devices keeps both copies.

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

const rows = (db: Database) => db.query("SELECT id, to_device, tries FROM outbox ORDER BY to_device").all() as { id: string; to_device: string; tries: number }[];

describe("outbox per device", () => {
  test("one id queued for two devices keeps both, and each leaves on its own when the relay takes it", async () => {
    const r = startRelay();
    closers.push(r.close);
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const c = await makeDevice("gamma", r.url, dirs);
    for (const other of [b, c]) {
      const { link } = await createInvite(a.ctx, a.db, "mine");
      await joinLink(other.ctx, other.db, link, { mine: true });
      await pollOnce(a.ctx, a.db);
    }
    const idB = (await ensureIdentity(b.dir)).deviceId;
    const idC = (await ensureIdentity(c.dir)).deviceId;
    const down = { ...a.ctx, url: "http://127.0.0.1:1" }; // relay unreachable: both queue
    const id = "ABCDEFGHJKMNPQRS";
    expect(await sendTo(down, a.db, idB, JSON.stringify({ k: "msg" }), id)).toBe("queued");
    expect(await sendTo(down, a.db, idC, JSON.stringify({ k: "msg" }), id)).toBe("queued");
    expect(rows(a.db).map((x) => x.to_device).sort()).toEqual([idB, idC].sort());
    expect(await flushOutbox(a.ctx, a.db)).toBe(2);
    expect(rows(a.db)).toEqual([]);
  });

  test("an old database keyed by id alone is rebuilt with every row kept, once", () => {
    const dir = mkdtempSync(join(tmpdir(), "peers-outbox-"));
    dirs.push(dir);
    mkdirSync(join(dir, "peers"), { recursive: true });
    const old = new Database(peersDbPath(dir), { create: true });
    old.run("CREATE TABLE outbox (id TEXT PRIMARY KEY, to_device TEXT NOT NULL, envelope TEXT NOT NULL, created_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)");
    old.run("INSERT INTO outbox VALUES ('M1', 'D1', '{}', 1, 3)");
    old.close();
    const db = openPeersDb(dir);
    expect(rows(db)).toEqual([{ id: "M1", to_device: "D1", tries: 3 }]);
    db.run("INSERT INTO outbox VALUES ('M1', 'D2', '{}', 2, 0)");
    expect(rows(db)).toHaveLength(2);
    keyOutboxByDevice(db); // already keyed: nothing changes
    expect(rows(db)).toHaveLength(2);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
