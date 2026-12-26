import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { openAsOwner } from "../src/browser/browser.owner.ts";
import { profilesFile } from "../src/browser/browser.paths.ts";
import { listProfiles } from "../src/browser/browser.profiles.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The owner opening or taking over a browser is remembered on the profile; a copy does not count.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  await site.stop();
  rig.stop();
});

const OWNER: Caller = { agent: false, id: null, by: "loopback" }; // test-only: the dashboard page
const agentOpen = (id = "abcdef123456") => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(id), rig.deps);
const ownerOpen = (profile: string) => openAsOwner({ profile, url: `${site.url}/account` }, OWNER, rig.deps);
const usedAt = (name: string) => listProfiles().find((p) => p.name === name)?.ownerUsedAt ?? null;

test("an owner session on the profile itself is remembered; one on a copy is not", async () => {
  await agentOpen();
  expect((await ownerOpen("admin")).clone).toBeTruthy();
  expect((await ownerOpen("mine")).clone).toBeNull();
  await until(() => usedAt("mine") !== null);
  expect(usedAt("admin")).toBeNull();
});

test("a visible window counts whoever opened it, on the profile itself only", async () => {
  const open = (profile: string, id: string, headed: boolean) => openSession({ url: `${site.url}/account`, profile, task: "t", headed }, caller(id), rig.deps);
  await open("admin", "abcdef123456", false);
  expect(usedAt("admin")).toBeNull();
  expect((await open("admin", "bbbbbbbb2222", true)).clone).toBeTruthy();
  expect(usedAt("admin")).toBeNull();
  await open("seen", "cccccccc3333", true);
  await until(() => usedAt("seen") !== null);
});

test("take over is remembered, not for a copy, and a record that fails does not stop it", async () => {
  const first = await agentOpen();
  const copy = await agentOpen("bbbbbbbb2222");
  const c = await client(start({ hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: 60_000 } } })); // test-only: no reap during the test
  const take = async (id: string, on: boolean) => {
    c.send({ type: "bcontrol", id, take: on });
    await until(() => readSession(id)?.control === (on ? "owner" : "agent"));
  };
  await take(copy.id, true);
  expect(usedAt("admin")).toBeNull();
  await take(first.id, true);
  await until(() => usedAt("admin") !== null);

  await take(first.id, false);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const store = readFileSync(profilesFile(), "utf8");
  writeFileSync(profilesFile(), "{");
  try {
    await take(first.id, true);
    await until(() => warn.mock.calls.some((a) => String(a[0]).includes("not recorded")));
    expect(c.frames.filter((f) => f.type === "berror")).toEqual([]);
  } finally {
    writeFileSync(profilesFile(), store);
    warn.mockRestore();
  }
});
