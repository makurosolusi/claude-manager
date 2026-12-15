import { afterEach, beforeEach, expect, test } from "bun:test";
import { setControl } from "../src/browser/browser.control.ts";
import { claimAttach, openAsOwner } from "../src/browser/browser.owner.ts";
import { IDLE_CLOSE_MS, reapReason } from "../src/browser/browser.reap.ts";
import { readSession, updateSession } from "../src/browser/browser.registry.ts";
import { BLANK_URL } from "../src/browser/browser.session.ts";
import { attentionDeps } from "../src/commands/browser.command.attention.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// Owner-started sessions (browser v2): control "owner" from the start, one agent may attach, exit 75 until the owner
// hands over, needs-you and wait work, the idle reap rule, and the cap.

let rig: Rig;
let site: PageServer;
let errs: string[];
const savedNotify = attentionDeps.notify;
const savedPoll = attentionDeps.pollMs;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
  errs = [];
  attentionDeps.notify = async () => ({}) as never; // test-only: no host
  attentionDeps.pollMs = 20; // test-only
});
afterEach(async () => {
  attentionDeps.notify = savedNotify;
  attentionDeps.pollMs = savedPoll;
  await site.stop();
  rig.stop();
});

const OWNER: Caller = { agent: false, id: null, by: "loopback" }; // test-only: the dashboard page
const agentA = () => caller("aaaaaaaa1111", "coder");
const agentB = () => caller("bbbbbbbb2222");
const ioFor = (who: Caller): BrowserIo => ({ deps: rig.deps, caller: who, out: () => undefined, err: (t) => void errs.push(t) });
const run = (args: string[], who: Caller) => runBrowser(args, ioFor(who));
const ownerOpen = (profile = "admin") => openAsOwner({ profile, url: `${site.url}/account` }, OWNER, rig.deps);

test("an owner session is held by the owner from the start and marked as started by them", async () => {
  const rec = await ownerOpen();
  expect(rec.id).toMatch(/^b-owner-\d+$/);
  expect(readSession(rec.id)).toMatchObject({ control: "owner", controlBy: "dashboard:loopback", startedBy: "owner", attached: null, login: false, headed: false });
  expect(readSession(rec.id)!.owner).toEqual({ callerId: null, agent: "owner", task: "" });
  expect(rig.acquired).toEqual(["admin"]);
});

test("with no address it opens about:blank", async () => {
  const real = rig.deps.run;
  rig.deps.run = (argv, stdin) => real(argv.map((a) => (a === BLANK_URL ? `${site.url}/account` : a)), stdin); // test-only: the fake cannot load about:blank
  const rec = await openAsOwner({ profile: "fresh" }, OWNER, rig.deps);
  expect(rec.url).toBe(BLANK_URL);
  expect(rig.fake.calls().find((c) => c.argv.includes("open"))?.argv.at(-1)).toBe(`${site.url}/account`);
});

test("the first agent attaches; read-only verbs run, others exit 75 until the owner hands over; a second agent is refused", async () => {
  const { id } = await ownerOpen();
  expect(await run(["snapshot", "--session", id], agentA())).toBe(0);
  expect(readSession(id)!.attached).toEqual({ callerId: "aaaaaaaa1111", agent: "coder" });
  expect(await run(["click", "#go"], agentA())).toBe(75); // attached: its default session
  expect(errs.at(-1)).toMatch(/Owner has control/);
  expect(rig.fake.clicks(id)).toEqual([]);
  await expect(run(["snapshot", "--session", id], agentB())).rejects.toMatchObject({ code: "forbidden" });
  expect(claimAttach(id, agentB())).toBeNull();
  expect(readSession(id)!.attached?.callerId).toBe("aaaaaaaa1111");
  await setControl(id, "agent", "dashboard:loopback");
  expect(await run(["click", "#go"], agentA())).toBe(0);
  expect(rig.fake.clicks(id)).toEqual(["#go"]);
});

test("an agent may not close an owner session, nor attach without a caller id", async () => {
  const { id } = await ownerOpen();
  await expect(run(["close", id], agentA())).rejects.toMatchObject({ code: "forbidden" });
  expect(claimAttach(id, caller(null))).toBeNull();
  expect(readSession(id)).not.toBeNull();
});

test("no agent attaches to a Log in session, not even to read it", async () => {
  const { id } = await openAsOwner({ profile: "admin", url: `${site.url}/login`, login: true }, OWNER, rig.deps);
  for (const args of [["snapshot", "--session", id], ["get", "url", "--session", id], ["wait", "--session", id]]) {
    await expect(run(args, agentA())).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("login window") });
  }
  expect(claimAttach(id, agentA())).toBeNull();
  expect(readSession(id)!.attached).toBeNull();
});

test("a blocked verb does not attach; plain close never picks an attached owner session", async () => {
  const { id } = await ownerOpen();
  for (const args of [["get", "cdp-url", "--session", id], ["connect", "9222", "--session", id], ["--cdp", "9222", "snapshot", "--session", id]]) {
    await expect(run(args, agentA())).rejects.toMatchObject({ code: "forbidden" });
  }
  expect(readSession(id)!.attached).toBeNull();
  expect(await run(["snapshot", "--session", id], agentA())).toBe(0);
  expect(readSession(id)!.attached?.callerId).toBe("aaaaaaaa1111");
  await expect(run(["close"], agentA())).rejects.toMatchObject({ reason: "not_found" }); // its own sessions only: it has none
  expect(readSession(id)).not.toBeNull();
});

test("needs-you marks an owner session and wait returns once the owner hands it over", async () => {
  const { id } = await ownerOpen();
  expect(await run(["needs-you", "please log in", "--session", id], agentA())).toBe(0);
  expect(readSession(id)!.attention).toBe("please log in");
  const waiting = run(["wait"], agentA());
  await Bun.sleep(100);
  await setControl(id, "agent", "dashboard:loopback");
  expect(await waiting).toBe(0);
});

test("an unattached owner session is reaped when idle even while the owner holds it; an attached one is not", async () => {
  const { id } = await ownerOpen();
  const idle = () => updateSession(id, (r) => void (r.lastBeat = Date.now() - IDLE_CLOSE_MS));
  idle();
  expect(await reapReason(readSession(id)!, rig.deps)).toBe("idle");
  claimAttach(id, agentA());
  idle();
  expect(await reapReason(readSession(id)!, rig.deps)).toBeNull();
});

test("a full cap refuses the owner with the open ids instead of closing an agent's browser", async () => {
  rig.deps.totalMem = () => 0; // test-only: cap 2
  const a = await ownerOpen("one");
  const b = await ownerOpen("two");
  await expect(ownerOpen("three")).rejects.toMatchObject({ reason: "conflict", message: expect.stringContaining(`${a.id}, ${b.id}`) });
  expect(readSession(a.id)).not.toBeNull();
  expect(readSession(b.id)).not.toBeNull();
});
