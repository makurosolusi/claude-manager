import { afterEach, beforeEach, expect, test } from "bun:test";
import { finishSession } from "../src/browser/browser.owner.ts";
import { listProfiles } from "../src/browser/browser.profiles.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { runLogin } from "../src/commands/browser.command.login.ts";
import { wantHeadless } from "../src/commands/browser.command.login.headless.ts";
import { start, type PageServer } from "./browser/page.server";
import { makeRig, type Rig } from "./browser/session.deps";

// Headless `browser login`: display detection, the dashboard link, Done from the dashboard, the timeout. The browser is the fake agent-browser.

let rig: Rig;
let said: string[];
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
  said = [];
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});
const page = () => `${site.url}/account`;

const owner = { agent: false, id: "abcdef123456", by: "cli" }; // test-only
const io = (): BrowserIo => ({ deps: rig.deps, caller: owner, out: (t) => void said.push(t), err: () => undefined });
const dashboard = async () => "http://127.0.0.1:1/#/browser?session=x"; // test-only: no real dashboard
const lastLogin = () => listProfiles().find((p) => p.name === "admin")?.lastLoginAt ?? null;

test("display detection: Linux without DISPLAY or WAYLAND_DISPLAY is headless, macOS never, flags override", () => {
  expect(wantHeadless({}, "linux", {})).toBe(true);
  expect(wantHeadless({}, "linux", { DISPLAY: ":0" })).toBe(false);
  expect(wantHeadless({}, "linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
  expect(wantHeadless({}, "darwin", {})).toBe(false);
  expect(wantHeadless({ headed: true }, "linux", {})).toBe(false);
  expect(wantHeadless({ headless: true }, "darwin", { DISPLAY: ":0" })).toBe(true);
  expect(() => wantHeadless({ headed: true, headless: true })).toThrow(/either/);
});

test("headless login opens a login session, prints the live-view link and finishes when Done closes it", async () => {
  const done = runLogin(["admin", page(), "--headless"], io(), { pollMs: 10, dashboard });
  while (said.length === 0) await Bun.sleep(5); // the link is printed once the session is open
  const rec = readSessions()[0]!;
  expect(rec).toMatchObject({ login: true, headed: false, startedBy: "owner", profile: "admin" });
  expect(rig.fake.session(rec.id)?.headed ?? false).toBe(false);
  expect(said[0]).toContain("http://127.0.0.1:1/#/browser?session=x");
  expect(said[0]).toContain("press Done");
  expect(lastLogin()).toBeNull();
  await finishSession(rec.id, owner, rig.deps); // what the dashboard's Done button calls
  expect(await done).toBe(0);
  expect(said.at(-1)).toContain("Saved the login for admin");
  expect(lastLogin()).not.toBeNull();
  expect(readSessions()).toHaveLength(0);
});

test("a login left waiting past the timeout closes only its own session and records nothing", async () => {
  await expect(runLogin(["admin", page(), "--headless"], io(), { pollMs: 10, maxMs: 80, dashboard })).rejects.toThrow(/Done was not pressed in time/);
  expect(lastLogin()).toBeNull();
  expect(readSessions()).toHaveLength(0);
});

test("--timeout must be a positive number of minutes", async () => {
  await expect(runLogin(["admin", "--headless", "--timeout", "soon"], io(), { dashboard })).rejects.toThrow(/--timeout/);
  expect(readSessions()).toHaveLength(0);
});
