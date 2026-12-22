import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { AUDIT_KEEP_MS, listAudit } from "../src/peers/peers.audit.ts";
import { getContact, saveContact } from "../src/peers/peers.contacts.ts";
import { addMissingColumns } from "../src/peers/peers.db.ts";
import { pruneChat } from "../src/peers/peers.prune.ts";
import {
  DAY_MS, DEFAULT_SETTINGS, decideArrival, DIRECT_TURNS_PER_HOUR, enqueue, expireWaiting, forward, getReview, holdForOwner, listReview, messageSettings, nextState, raiseAsk, redirect, reject, rejectAndBlock, rejectWaitingOf,
  saveMessageSettings,
} from "../src/peers/peers.review.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// The review queue: arrival decision, the moves out of "waiting", the audit rows they write, expiry and pruning.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));

const FRIEND = "AAAAAAAAAAAAAAAA";
const T0 = 1_000_000_000_000;
const SECRET = "the launch code is 1234";

async function store(): Promise<Database> {
  const dev = await makeDevice("rv", "http://127.0.0.1:1", dirs);
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  dev.db.query("INSERT INTO threads (id, created_at) VALUES ('T1', ?)").run(T0);
  return dev.db;
}
const arrive = (db: Database, id: string, extra: Partial<Parameters<typeof enqueue>[1]> = {}, now = T0) =>
  enqueue(db, { from: FRIEND, id, thread: "T1", target: "kambing@shop", perms: null, ...extra }, now);
/** A message that arrived and that the reply desk found to ask for work: it waits for the owner. */
const asks = (db: Database, id: string, now = T0) => (arrive(db, id, {}, now), raiseAsk(db, FRIEND, id, "Asks for work.", now));

/** The row 3.30 and older wrote on Forward, which let the device's later messages in the thread pass. */
const approveAsBefore = (db: Database) => db.query("INSERT INTO review_approvals (thread_id, device, at, target) VALUES ('T1', ?, ?, 'kambing@shop')").run(FRIEND, T0);

describe("pure decisions", () => {
  test("arrival: limited, then rejected thread, else direct; nothing starts as forwarded", () => {
    expect(decideArrival({ overLimit: false, threadRejected: false })).toMatchObject({ state: "direct", by: "system" });
    expect(decideArrival({ overLimit: false, threadRejected: true })).toMatchObject({ state: "rejected", by: "system" });
    expect(decideArrival({ overLimit: true, threadRejected: true })).toMatchObject({ state: "limited", by: "system" });
    expect(decideArrival({ overLimit: false, threadRejected: false, directOver: true })).toMatchObject({ state: "waiting", by: "system", reason: "direct-limit" });
  });

  test("over the direct-turn cap the message waits for the owner, and the owner can still pass it on", async () => {
    const db = await store();
    const over = await arrive(db, "m-over", { directOver: true });
    expect(over).toBe("waiting");
    expect(getReview(db, FRIEND, "m-over")?.state).toBe("waiting");
    expect(forward(db, FRIEND, "m-over")).toMatchObject({ state: "forwarded" });
    expect(DIRECT_TURNS_PER_HOUR).toBe(10);
  });

  test("holdForOwner moves a direct message to waiting with a new expiry and an audit row", async () => {
    const db = await store();
    await arrive(db, "m-hold");
    const held = holdForOwner(db, FRIEND, "m-hold", T0 + 1000);
    expect(held).toMatchObject({ state: "waiting", decidedBy: null });
    expect(listAudit(db).some((a) => a.action === "hold" && a.msg === "m-hold")).toBe(true);
    expect(holdForOwner(db, FRIEND, "m-hold")).toBeNull(); // already decided by the system: no second move
  });
  test("a waiting item can move; the owner may decide on a direct one, which never expires; a decided one stays", () => {
    expect((["forward", "redirect", "reject", "expire"] as const).map((a) => nextState("direct", a))).toEqual(["forwarded", "redirected", "rejected", null]);
    expect(nextState("waiting", "forward")).toBe("forwarded");
    expect(nextState("waiting", "expire")).toBe("expired");
    expect(nextState("forwarded", "reject")).toBeNull();
  });
});

describe("migration", () => {
  test("new tables and columns exist, and running the migration again changes nothing", async () => {
    const db = await store();
    addMissingColumns(db);
    const names = (t: string) => (db.query(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(names("contacts").filter((n) => n === "muted_until")).toHaveLength(1);
    expect(names("threads")).toEqual(expect.arrayContaining(["muted_until", "approved_at", "rejected_at"]));
    for (const t of ["review", "audit", "delivery"]) expect(names(t).length).toBeGreaterThan(3);
  });
});

describe("settings", () => {
  test("a missing row means the defaults; saving changes only what is given; a damaged row falls back", async () => {
    const db = await store();
    expect(messageSettings(db)).toEqual({ talk: true, stopAll: false, expiryDays: 7, managersOff: [], direct: true });
    expect(DEFAULT_SETTINGS.managersOff).toEqual([]);
    expect(saveMessageSettings(db, { stopAll: true })).toEqual({ talk: true, stopAll: true, expiryDays: 7, managersOff: [], direct: true });
    expect(messageSettings(db).stopAll).toBe(true);
    db.query("UPDATE meta SET value = '{bad' WHERE key = 'messages:settings'").run();
    expect(messageSettings(db)).toEqual({ talk: true, stopAll: false, expiryDays: 7, managersOff: [], direct: true });
  });
});

describe("queue", () => {
  test("a new message is direct; an ask makes it wait with an expiry from the settings; a replay returns the stored state and writes nothing", async () => {
    const db = await store();
    saveMessageSettings(db, { expiryDays: 2 });
    expect(arrive(db, "M1")).toBe("direct");
    expect(listReview(db)).toEqual([]);
    raiseAsk(db, FRIEND, "M1", "Asks for work.", T0 + DAY_MS);
    expect(listReview(db)).toMatchObject([{ fromDevice: FRIEND, msgId: "M1", target: "kambing@shop", ask: "Asks for work.", expiresAt: T0 + 3 * DAY_MS, decidedBy: null }]);
    expect(raiseAsk(db, FRIEND, "M1", "Again.")).toBeNull();
    const rows = listAudit(db).length;
    expect(arrive(db, "M1")).toBe("waiting");
    expect(listAudit(db)).toHaveLength(rows);
  });

  test("over the limit is limited; a stored always-allow rule is ignored, so its message is only direct; both are audited", async () => {
    const db = await store();
    expect(arrive(db, "M1", { overLimit: true })).toBe("limited");
    expect(arrive(db, "M2", { perms: { autoForward: ["*"] } })).toBe("direct");
    expect(listReview(db, "direct")).toMatchObject([{ msgId: "M2", decidedBy: "system" }]);
    expect(listAudit(db).map((a) => [a.actor, a.action, a.detail]).reverse()).toEqual([["system", "arrive-limited", "rate-limit"], ["system", "arrive-direct", "new"]]);
  });

  test("forward lets that one message through and approves nothing else: the next one of the thread is only direct", async () => {
    const db = await store();
    arrive(db, "M1");
    expect(forward(db, FRIEND, "M1", T0 + 5)).toMatchObject({ state: "forwarded", decidedBy: "owner", decidedAt: T0 + 5 });
    expect(db.query("SELECT COUNT(*) AS n FROM review_approvals").get()).toEqual({ n: 0 });
    expect(arrive(db, "M2")).toBe("direct");
    expect(forward(db, FRIEND, "M1")).toBeNull(); // already decided
    expect(forward(db, FRIEND, "nope")).toBeNull();
  });

  test("an approval stored by an older version stays in place and is ignored", async () => {
    const db = await store();
    approveAsBefore(db);
    expect(arrive(db, "M1")).toBe("direct");
    expect(db.query("SELECT target FROM review_approvals WHERE thread_id = 'T1'").all()).toEqual([{ target: "kambing@shop" }]);
  });

  test("pruning a quiet thread removes the approvals an older version stored", async () => {
    const db = await store();
    arrive(db, "M1");
    forward(db, FRIEND, "M1", T0 + 5);
    approveAsBefore(db);
    pruneChat(db, T0 + 100 * DAY_MS);
    expect(db.query("SELECT COUNT(*) AS n FROM threads WHERE id = 'T1'").get()).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM review_approvals").get()).toEqual({ n: 0 });
  });

  test("a flood of limited messages writes one audit row per device per hour", async () => {
    const db = await store();
    for (const [i, id] of ["M1", "M2", "M3"].entries()) expect(arrive(db, id, { overLimit: true }, T0 + i * 1000)).toBe("limited");
    expect(listAudit(db).filter((a) => a.action === "arrive-limited")).toHaveLength(1);
    expect(listReview(db, "limited")).toHaveLength(3);
    arrive(db, "M4", { overLimit: true }, T0 + 3_600_001);
    expect(listAudit(db).filter((a) => a.action === "arrive-limited")).toHaveLength(2);
  });

  test("redirect names the other manager and adds it to the thread", async () => {
    const db = await store();
    arrive(db, "M1");
    expect(redirect(db, FRIEND, "M1", "rusa@office", T0 + 1)).toMatchObject({ state: "redirected", toHandle: "rusa@office", target: "kambing@shop" });
    expect(db.query("SELECT handle FROM members WHERE thread_id = 'T1'").all()).toEqual([{ handle: "rusa@office" }]);
  });

  test("reject turns one message away, not its thread; a thread marked by an older version still rejects; block also blocks the device", async () => {
    const db = await store();
    arrive(db, "M1");
    expect(reject(db, FRIEND, "M1", T0 + 1)).toMatchObject({ state: "rejected", decidedBy: "owner" });
    expect(arrive(db, "M2")).toBe("direct");
    db.query("UPDATE threads SET rejected_at = ? WHERE id = 'T1'").run(T0);
    expect(arrive(db, "M4")).toBe("rejected");
    expect(getContact(db, FRIEND)?.blocked).toBe(false);
    db.query("INSERT INTO threads (id, created_at) VALUES ('T2', ?)").run(T0);
    enqueue(db, { from: FRIEND, id: "M3", thread: "T2", target: "kambing@shop", perms: null }, T0);
    expect(rejectAndBlock(db, FRIEND, "M3", T0 + 2)).toMatchObject({ state: "rejected" });
    expect(getContact(db, FRIEND)?.blocked).toBe(true);
    expect(listAudit(db).map((a) => a.action)).toContain("reject-block");
  });

  test("unlinking or blocking rejects everything of that device still waiting, by the system", async () => {
    const db = await store();
    asks(db, "M1");
    asks(db, "M2");
    expect(rejectWaitingOf(db, FRIEND, T0 + 1)).toBe(2);
    expect(listReview(db, "rejected").every((r) => r.decidedBy === "system")).toBe(true);
  });

  test("expiry moves only waiting items past their time; prune does it too and keeps audit rows for 180 days", async () => {
    const db = await store();
    asks(db, "M1");
    arrive(db, "M3"); // direct: never expires
    expect(expireWaiting(db, T0 + 6 * DAY_MS)).toBe(0);
    expect(expireWaiting(db, T0 + 7 * DAY_MS)).toBe(1);
    expect(listReview(db, "expired")).toMatchObject([{ msgId: "M1", decidedBy: "system" }]);
    asks(db, "M5", T0 + 8 * DAY_MS);
    pruneChat(db, T0 + 16 * DAY_MS);
    expect(listReview(db, "expired").map((r) => r.msgId)).toContain("M5");
    expect(listAudit(db).length).toBeGreaterThan(0);
    pruneChat(db, T0 + 7 * DAY_MS + AUDIT_KEEP_MS + 1); // every M1 row is now older than 180 days, the M5 rows are not
    const left = listAudit(db).map((a) => a.msg);
    expect(left).not.toContain("M1");
    expect(left).toContain("M5");
  });

  test("the audit never holds message text, and its detail is cut short", async () => {
    const db = await store();
    db.query("INSERT INTO messages (id, thread_id, from_device, body, at) VALUES ('M1', 'T1', ?, ?, ?)").run(FRIEND, JSON.stringify({ text: SECRET }), T0);
    arrive(db, "M1");
    forward(db, FRIEND, "M1");
    expect(JSON.stringify(db.query("SELECT * FROM audit").all())).not.toContain("launch");
    expect(JSON.stringify(db.query("SELECT * FROM review").all())).not.toContain("launch");
  });
});
