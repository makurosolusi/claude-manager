import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { autolinkKey } from "../src/nodes/nodes.autolink.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { openThread } from "../src/peers/peers.thread.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/peers for the Contacts page: which open invites are automatic, and which node auto-links have not worked yet.

useTempHome();
const T = { "x-cm-token": TOKEN };
const dirs: string[] = [];
const closers: (() => void)[] = [];
const realDeps = { ...peersApiDeps };

beforeEach(() => { h.db = openDb(); });
afterEach(() => {
  Object.assign(peersApiDeps, realDeps);
  for (const c of closers.splice(0)) c();
  cleanDirs(dirs);
  h.db.close();
});

describe("GET /api/peers for the Contacts page", () => {
  test("a mesh invite is marked auto; failed node links list as linking, successes and damaged rows do not", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    const mine = await makeDevice("laptop", relay.url, dirs);
    peersApiDeps.ctx = () => mine.ctx;
    peersApiDeps.managers = () => [];
    expect((await call(req("POST", "/api/peers/invite", {}))).status).toBe(200);
    expect((await call(req("POST", "/api/peers/invite", { mine: true }))).status).toBe(200);
    const first = (await call(req("GET", "/api/peers", undefined, T))).body as { invites: { id: string; trust: string }[] };
    const meshId = first.invites.find((i) => i.trust === "mine")!.id;
    const set = (key: string, value: string) => mine.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
    set("mesh:OFFICE0000000000", JSON.stringify({ invite: meshId, for: "OFFICE0000000000", via: "X", until: Date.now() + 60_000 }));
    set(autolinkKey("noc-1"), JSON.stringify({ at: 1, ok: false, reason: "timed out", retryAt: 2 }));
    set(autolinkKey("office"), JSON.stringify({ at: 1, ok: true, reason: null, retryAt: null }));
    set(autolinkKey("broken"), "{not json");

    const r = await call(req("GET", "/api/peers", undefined, T));
    expect(r.status).toBe(200);
    const body = r.body as { invites: { trust: string; auto: boolean }[]; linking: unknown[] };
    expect(body.invites.map((i) => [i.trust, i.auto]).sort()).toEqual([["contact", false], ["mine", true]]);
    expect(body.linking).toEqual([{ node: "noc-1", at: 1, reason: "timed out", retryAt: 2 }]);
  });

  test("the thread list counts unread messages from other devices only", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    const mine = await makeDevice("laptop", relay.url, dirs);
    peersApiDeps.ctx = () => mine.ctx;
    const me = (await ensureIdentity(mine.dir)).deviceId;
    const t = openThread(mine.db, `${me}/m1`, ["OTHER00000000000/x"], "hello");
    const add = (id: string, from: string, readAt: number | null) =>
      mine.db.query("INSERT INTO messages (id, thread_id, from_device, body, at, read_at) VALUES (?, ?, ?, '{}', 1, ?)").run(id, t.id, from, readAt);
    add("a", "OTHER00000000000", null);
    add("b", "OTHER00000000000", null);
    add("c", "OTHER00000000000", 5);
    add("d", me, null);
    const r = await call(req("GET", "/api/peers/threads", undefined, T));
    expect((r.body as { threads: { id: string; unread: number }[] }).threads).toMatchObject([{ id: t.id, unread: 2 }]);
  });
});
