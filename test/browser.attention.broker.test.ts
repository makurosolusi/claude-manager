import { afterEach, beforeEach, expect, test } from "bun:test";
import { markNeedsYou } from "../src/browser/browser.attention.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The owner's hand-back on the dashboard clears the session's needs-you, and bevent carries it while it is set.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  await Bun.sleep(50); // let the broker's `stream disable` calls finish before the fake goes
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test

test("take over then hand back clears needs-you; bevent shows it until then", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "pay" }, caller(), rig.deps);
  markNeedsYou(s.id, "a CAPTCHA", 1000);
  const port = start({ hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } });
  const c = await client(port);
  await until(() => c.frames.some((f) => f.type === "bevent" && (f.sessions as { needsYou: unknown }[])[0]?.needsYou !== null));
  const ev = c.frames.find((f) => f.type === "bevent")!;
  expect((ev.sessions as { needsYou: unknown }[])[0]!.needsYou).toEqual({ reason: "a CAPTCHA", at: 1000 });
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  expect(readSession(s.id)?.attention).toBe("a CAPTCHA"); // taking over alone does not clear it
  c.send({ type: "bcontrol", id: s.id, take: false });
  await until(() => readSession(s.id)?.control === "agent" && readSession(s.id)?.attention === null);
  expect(readSession(s.id)?.needsYouAt).toBeNull();
});
