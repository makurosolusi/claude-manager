import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLedger, type LedgerRow } from "../src/browser/browser.ledger.ts";
import { browserDir, historySessionDir, profileDir, profilesFile } from "../src/browser/browser.paths.ts";
import { acquireProfile, listProfiles, markOwnerUsed, META_FILE, noteOwnerUse, noteProfile, setHolderCheck } from "../src/browser/browser.profiles.ts";
import { measureStale, profileSizes, SIZE_MAX_AGE_MS, sizesSettled } from "../src/browser/browser.profiles.size.ts";
import { PANEL_PROFILE, PROFILE_IN_USE, restoreProfiles, trashProfiles } from "../src/browser/browser.profiles.trash.ts";
import { listHistory, recentPages } from "../src/browser/browser.history.ts";
import { VIDEO_PROFILE } from "../src/browser/browser.types.ts";
import { runProfiles } from "../src/commands/browser.command.profiles.ts";
import { CLEANUP_IDS, isCleanupId, listEntries } from "../src/machine/cleanup.catalog.ts";
import { previewCleanup } from "../src/machine/cleanup.service.ts";
import { trash, trashDir } from "../src/machine/trash.store.ts";
import { markActor } from "../src/server/access.guard.ts";
import { browserModule } from "../src/server/browser.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { MachineDeps } from "../src/server/machine.api.ts";
import type { RestoreResult, TrashView } from "../src/server/machine.types.ts";
import { routeMachineWrite } from "../src/server/machine.write.api.ts";
import { restoreSummary } from "../src/web/lib/machine.text.ts";
import { useTempHome } from "./test.home.ts";

// Deleting a profile goes to the app's trash and comes back; sizes, usage, recent pages and the history cache.

useTempHome();
afterEach(async () => {
  setHolderCheck(null);
  await sizesSettled();
});

// test-only values
const TOKEN = "k".repeat(64);
const BASE = "http://127.0.0.1:4567";

function seed(name: string, cookie = `cookie-of-${name}`) {
  mkdirSync(join(profileDir(name), "Default"), { recursive: true });
  writeFileSync(join(profileDir(name), "Default", "Cookies"), cookie);
}
const cookieOf = (name: string) => readFileSync(join(profileDir(name), "Default", "Cookies"), "utf8");
const byName = (name: string) => listProfiles().find((p) => p.name === name);

function row(session: string, ts: number, over: Partial<LedgerRow> = {}) {
  expect(appendLedger({ ts, session, agent: "agent", profile: "work", target: "a.test/x", verb: "open", decision: "allow", result: "ok", ...over })).toBeNull();
}

const get = async (path: string) => (await (await browserModule.read(undefined as never, new URL(`${BASE}${path}`)))!.json()) as Record<string, any>;
async function post(path: string, body: unknown, agent = false, method = "POST") {
  const req = new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (agent) markActor(req, "manager:abcdef123456");
  const res = await browserModule.write(req, undefined as never, path, { token: TOKEN, readOnly: false }, 4567);
  return { status: res.status, body: (await res.json()) as Record<string, any>, read: req.bodyUsed };
}

test("two profiles go to the trash in one batch and come back with files, note and times intact", async () => {
  seed("work");
  seed("shop");
  await noteProfile("work", { note: "the shop account", lastLoginAt: "2026-01-02T00:00:00.000Z" });
  const before = byName("work")!;

  const out = await trashProfiles(["work", "shop"]);
  expect(out).toMatchObject({ moved: ["work", "shop"], skipped: [] });
  expect(out.bytes).toBeGreaterThan(0);
  expect(listProfiles()).toEqual([]);
  expect(existsSync(profileDir("work"))).toBe(false);
  expect((await trash.view()).batches).toEqual([expect.objectContaining({ id: out.batch, item: "browser-profiles", count: 2, bytes: out.bytes, restorable: true })]);

  expect((await restoreProfiles(out.batch)).restored).toEqual(["work", "shop"]);
  expect(cookieOf("work")).toBe("cookie-of-work");
  expect(cookieOf("shop")).toBe("cookie-of-shop");
  expect(byName("work")).toMatchObject({ note: "the shop account", createdAt: before.createdAt, lastLoginAt: before.lastLoginAt });
  expect(existsSync(join(profileDir("work"), META_FILE))).toBe(false);
  expect((await trash.view()).batches).toEqual([]);
});

test("restoring on the Machine page brings the note back on the next list, and the file goes", async () => {
  seed("work");
  await noteProfile("work", { note: "kept" });
  const { batch } = await trashProfiles(["work"]);
  await trash.restore(batch);
  expect(existsSync(join(profileDir("work"), META_FILE))).toBe(true);
  expect(byName("work")?.note).toBe("kept");
  expect(existsSync(join(profileDir("work"), META_FILE))).toBe(false);
  expect(byName("work")?.note).toBe("kept");
});

test("a profile in use or with a live copy is skipped with the reason; the others still go", async () => {
  seed("held");
  seed("copied");
  seed("free");
  await acquireProfile("held", "s1");
  const first = await acquireProfile("copied", "s2");
  await acquireProfile("copied", "s3");
  await first.release();
  const out = await trashProfiles(["held", "copied", "free", "ghost"]);
  expect(out.moved).toEqual(["free"]);
  expect(out.skipped).toEqual([{ name: "held", reason: PROFILE_IN_USE }, { name: "copied", reason: PROFILE_IN_USE }, { name: "ghost", reason: "no such profile" }]);
  expect(cookieOf("held")).toBe("cookie-of-held");
});

test("restoring onto a name in use brings it back under a free name, with its note, overwriting nothing", async () => {
  seed("work", "old");
  await noteProfile("work", { note: "old one" });
  const { batch } = await trashProfiles(["work"]);
  seed("work", "new");
  seed("work-restored", "other");
  expect(await restoreProfiles(batch)).toEqual({ restored: ["work-restored-2"], renamed: [{ from: "work", to: "work-restored-2" }], kept: [] });
  expect([cookieOf("work"), cookieOf("work-restored"), cookieOf("work-restored-2")]).toEqual(["new", "other", "old"]);
  expect(byName("work-restored-2")?.note).toBe("old one");
  expect((await trash.view()).batches).toEqual([]);
});

test("Restore on the Machine page brings a profile whose name is in use back under another name and says so", async () => {
  seed("default", "old");
  const { batch } = await trashProfiles(["default"]);
  seed("default", "new");
  const req = new Request(`${BASE}/api/machine/trash/restore`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ batch }) });
  const deps = { trash, usage: { start: () => {} } } as unknown as MachineDeps;
  const res = await routeMachineWrite(req, "/api/machine/trash/restore", { token: TOKEN, readOnly: false }, 4567, deps, { projects: [] } as never);
  expect(res.status).toBe(200);
  const body = (await res.json()) as RestoreResult;
  expect(body).toMatchObject({ restored: 1, kept: 0, skipped: [], renamed: [{ from: "default", to: "default-restored" }], batches: [] });
  expect([cookieOf("default"), cookieOf("default-restored")]).toEqual(["new", "old"]);
  expect(restoreSummary(body)).toBe("Restored 1 item. default is back in use, so the old one came back as default-restored.");
});

test("DELETE /trash with keepProfiles empties the rest and keeps the saved logins; without it, all goes", async () => {
  seed("work");
  const profiles = (await trashProfiles(["work"])).batch;
  const other = join(trashDir(), "2026-01-01T00-00-00-000Z-plans-00000000");
  mkdirSync(other, { recursive: true });
  const deps = { trash, usage: { start: () => {} } } as unknown as MachineDeps;
  const empty = async (extra: object) => {
    const req = new Request(`${BASE}/api/machine/trash`, { method: "DELETE", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ batch: "all", confirm: true, ...extra }) });
    const res = await routeMachineWrite(req, "/api/machine/trash", { token: TOKEN, readOnly: false }, 4567, deps, { projects: [] } as never);
    expect(res.status).toBe(200);
    return ((await res.json()) as TrashView).batches.map((b) => b.id);
  };
  expect(await empty({ keepProfiles: true })).toEqual([profiles]);
  expect(existsSync(other)).toBe(false);
  expect(await empty({})).toEqual([]);
});

test("the trash route judges a bulk move again; the owner's own pick of one profile is his call", async () => {
  await tracked("qa", 10);
  await tracked("noted", 10);
  await noteProfile("noted", { note: "keep" });
  await tracked("logged", 10);
  await noteProfile("logged", { lastLoginAt: daysAgo(9) });
  await tracked("mine", 10);
  await markOwnerUsed("mine");
  seed("before");
  const { body } = await post("/api/browser/profiles/trash", { names: ["qa", "noted", "logged", "mine", "before"] });
  expect(body.moved).toEqual(["qa"]);
  expect(body.skipped).toEqual([
    { name: "noted", reason: "it has a note" }, { name: "logged", reason: "a login is recorded" },
    { name: "mine", reason: "you have used it" }, { name: "before", reason: "it may hold a login of yours" },
  ]);
  expect((await post("/api/browser/profiles/trash", { names: ["before"], picked: true })).body.moved).toEqual(["before"]);
});

test("privacy mode refuses a note, so the mask never replaces the real text", async () => {
  seed("work");
  await noteProfile("work", { note: "in /Users/someone/secret" });
  setPrivacy(true);
  try {
    expect((await post("/api/browser/profiles/work/note", { note: "[path]" })).status).toBe(409);
  } finally {
    setPrivacy(false);
  }
  expect(byName("work")?.note).toBe("in /Users/someone/secret");
});

test("a trashed profile is never a clean-up item: no catalogue entry, preview or listing can reach it", async () => {
  seed("work");
  expect(isCleanupId("browser-profiles")).toBe(false);
  await expect(previewCleanup("browser-profiles" as never)).rejects.toThrow(/unknown cleanup item/);
  const listed = (await Promise.all(CLEANUP_IDS.map((id) => listEntries(id)))).flat();
  expect(listed.filter((rel) => rel.startsWith("browser"))).toEqual([]);
});

test("the trash route skips the video panel's profile; an explicit delete of that name still moves it", async () => {
  seed(VIDEO_PROFILE);
  const r = await post("/api/browser/profiles/trash", { names: [VIDEO_PROFILE] });
  expect(r.body).toMatchObject({ moved: [], skipped: [{ name: VIDEO_PROFILE, reason: PANEL_PROFILE }] });
  expect((await get("/api/browser/profiles")).profiles).toEqual([expect.objectContaining({ name: VIDEO_PROFILE, own: true })]);
  const out: string[] = [];
  expect(await runProfiles(["rm", VIDEO_PROFILE], { out: (s: string) => out.push(s), caller: { agent: false, id: null, by: "owner" } } as never)).toBe(0);
  expect(out.join("")).toContain("Machine > Trash > Restore");
  expect((await trash.view()).batches).toHaveLength(1);
});

test("an agent is refused on every profile write before its body is read", async () => {
  seed("work");
  for (const [path, body, method] of [
    ["/api/browser/profiles/trash", { names: ["work"] }, "POST"],
    ["/api/browser/profiles/restore", { batch: "x" }, "POST"],
    ["/api/browser/profiles/work/note", { note: "n" }, "POST"],
    ["/api/browser/profiles/work", {}, "DELETE"],
  ] as const) {
    expect(await post(path, body, true, method)).toMatchObject({ status: 403, read: false });
  }
  expect(cookieOf("work")).toBe("cookie-of-work");
});

test("note and trash routes: trimmed note, 200 at most, unknown names and paths refused", async () => {
  seed("work");
  expect((await post("/api/browser/profiles/work/note", { note: "  bills  " })).body.profile).toMatchObject({ name: "work", note: "bills" });
  expect((await post("/api/browser/profiles/work/note", { note: "x".repeat(201) })).status).toBe(400);
  expect((await post("/api/browser/profiles/nobody/note", { note: "n" })).status).toBe(404);
  expect((await post("/api/browser/profiles/trash", { names: ["../work"] })).status).toBe(400);
  expect((await post("/api/browser/profiles/restore", { batch: "../../x" })).status).toBe(400);
  const moved = await post("/api/browser/profiles/trash", { names: ["work"], picked: true });
  expect((await post("/api/browser/profiles/restore", { batch: moved.body.batch })).body).toEqual({ restored: ["work"], renamed: [], kept: [] });
});

test("GET profiles answers before the size is measured, then keeps it for 6 h", async () => {
  seed("work");
  expect((await get("/api/browser/profiles")).profiles[0].bytes).toBeNull();
  await sizesSettled();
  const first = (await get("/api/browser/profiles")).profiles[0].bytes as number;
  expect(first).toBeGreaterThan(0);
  writeFileSync(join(profileDir("work"), "big"), "x".repeat(100_000));
  const now = Date.now();
  measureStale(["work"], now);
  await sizesSettled();
  expect(profileSizes().get("work")).toBe(first);
  measureStale(["work"], now + SIZE_MAX_AGE_MS + 1_000);
  await sizesSettled();
  expect(profileSizes().get("work")).toBeGreaterThan(first);
  expect(existsSync(join(browserDir(), "profiles.sizes.json"))).toBe(true);
});

test("usage per profile: sessions, who drove the newest, and whether the owner ever opened it", async () => {
  for (const n of ["work", "mine", "bare"]) seed(n);
  row("b-aaaa-1", 1_000, { by: "m-1" });
  row("b-aaaa-2", 2_000, { by: "m-2" });
  row("b-aaaa-3", 1_000, { profile: "mine", agent: "owner" });
  row("b-aaaa-4", 2_000, { profile: "mine" });
  const views = Object.fromEntries((await get("/api/browser/profiles")).profiles.map((p: any) => [p.name, p]));
  expect(views.work).toMatchObject({ sessions: 2, lastBy: { by: "m-2", agent: "agent" }, ownerUsed: false, own: false });
  expect(views.mine).toMatchObject({ sessions: 2, ownerUsed: true });
  expect(views.bare).toMatchObject({ sessions: 0, lastBy: null, ownerUsed: false });
});

test("unreadable history marks every profile as used by the owner", async () => {
  seed("work");
  mkdirSync(join(historySessionDir("b-aaaa-1"), "ledger.jsonl"), { recursive: true }); // a folder where the file should be
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect((await get("/api/browser/profiles")).profiles[0]).toMatchObject({ sessions: 0, ownerUsed: true });
    expect(warn).toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

const ownerUsed = async (name: string) => (await get("/api/browser/profiles")).profiles.find((p: any) => p.name === name).ownerUsed as boolean;
/** profiles.json as written before ownerUsedAt existed. */
function oldStore(name: string, createdAt: string) {
  const entry = { note: "", createdAt, lastLoginAt: null, lastUsedAt: null, heldBy: null };
  writeFileSync(profilesFile(), JSON.stringify({ profiles: { [name]: entry }, clones: {} }));
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

test("the owner's use sticks without any history, also through the trash and back", async () => {
  seed("work");
  expect(await ownerUsed("work")).toBe(false);
  await markOwnerUsed("work");
  const at = byName("work")!.ownerUsedAt!;
  expect(at).toBeString();
  expect(await ownerUsed("work")).toBe(true);
  const { batch } = await trashProfiles(["work"]);
  await restoreProfiles(batch);
  expect(byName("work")?.ownerUsedAt).toBe(at);
  expect(await ownerUsed("work")).toBe(true);
});

test("an old profiles.json works: young is unused, older than history holds is unknown and so used", async () => {
  seed("work");
  oldStore("work", daysAgo(29));
  expect(byName("work")?.ownerUsedAt).toBeNull();
  expect(await ownerUsed("work")).toBe(false);
  oldStore("work", daysAgo(31));
  expect(await ownerUsed("work")).toBe(true);
});

/** A profile born under this version (no folder before its entry), made `days` old. */
async function tracked(name: string, days: number) {
  await (await acquireProfile(name, "s1")).release();
  const store = JSON.parse(readFileSync(profilesFile(), "utf8"));
  Object.assign(store.profiles[name], { createdAt: daysAgo(days), lastUsedAt: daysAgo(days) });
  writeFileSync(profilesFile(), JSON.stringify(store));
}

test("a tracked profile is not the owner's by age alone, until he takes it over; the flag survives the trash", async () => {
  await tracked("qa", 60);
  expect(await ownerUsed("qa")).toBe(false);
  const { batch } = await trashProfiles(["qa"]);
  await restoreProfiles(batch);
  expect(byName("qa")?.ownerTracked).toBe(true);
  expect(await ownerUsed("qa")).toBe(false);
  noteOwnerUse({ id: "b-aaaa-1", profile: "qa", clone: null });
  expect(await ownerUsed("qa")).toBe(true);
});

test("a folder found without an entry is not tracked", async () => {
  seed("work");
  await noteProfile("work", { note: "n" });
  expect(byName("work")?.ownerTracked).toBeUndefined();
});

test("a mark that fails once is written by the retry", async () => {
  await tracked("qa", 1);
  const store = readFileSync(profilesFile(), "utf8");
  writeFileSync(profilesFile(), "{");
  noteOwnerUse({ id: "b-aaaa-1", profile: "qa", clone: null }); // the first try fails before this returns
  writeFileSync(profilesFile(), store);
  await Bun.sleep(0);
  expect(byName("qa")?.ownerUsedAt).toBeString();
});

test("a changed ledger is seen on the next call", async () => {
  row("b-aaaa-1", 1_000);
  expect((await listHistory({}, 10, 0)).sessions[0]).toMatchObject({ actions: 1, lastTarget: "a.test/x" });
  row("b-aaaa-1", 2_000, { verb: "click", to: "a.test/y" });
  expect((await listHistory({}, 10, 0)).sessions[0]).toMatchObject({ actions: 2, lastTarget: "a.test/y" });
  expect((await listHistory({}, 10, 0, new Set(["b-aaaa-1"]))).sessions[0]!.outcome).toBe("open");
});

test("recent: newest session per place and profile with a picture; no video, blank or picture-less ones", async () => {
  row("b-aaaa-1", 1_000, { thumb: "1000000000001.jpg" });
  row("b-aaaa-2", 2_000, { thumb: "1000000000002.jpg", by: "m-1" });
  row("b-aaaa-3", 3_000); // same place, no picture
  row("b-aaaa-4", 4_000, { profile: VIDEO_PROFILE, thumb: "1000000000004.jpg" });
  row("b-aaaa-5", 5_000, { target: "blank", thumb: "1000000000005.jpg" });
  row("b-aaaa-6", 6_000, { target: "b.test", profile: "shop" });
  ["about:blank", "chrome://newtab/", "chrome-error://chromewebdata/"].forEach((target, i) => row(`b-aaaa-${7 + i}`, 500 + i, { target, thumb: "1000000000007.jpg" }));
  const { recent, places } = await get("/api/browser/recent");
  expect(recent).toEqual([{ session: "b-aaaa-2", profile: "work", target: "a.test/x", at: 2_000, by: "m-1", agent: "agent", outcome: "stopped", thumb: "1000000000002.jpg" }]);
  expect(places).toEqual([{ target: "a.test/x", count: 3 }, { target: "b.test", count: 1 }]);
  expect((await recentPages(1)).places).toHaveLength(1);
});
