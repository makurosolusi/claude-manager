import { afterEach, beforeEach, expect, test } from "bun:test";
import { openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Wave 1 acceptance bug: the session file is written before the launch finishes (browser.session.ts claimSession), so
// the Browser page shows the tile and subscribes while `open` is still running. The viewer's `stream enable` then
// interleaves with open's own `stream disable` (browser.session.ts:123), and the view ends with "stream status gave no
// port; ... Streaming is not enabled for this session". Seen on real Chrome right after New browser and on an agent's
// tile opened while the page was showing.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  await Bun.sleep(50); // test-only: let the broker's stream disable finish before the fake goes
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const isStream = (argv: string[], sub: string) => argv.includes("stream") && argv.includes(sub);

test("a viewer that subscribes while open is still running gets a live view, not an error", async () => {
  // Orders the calls the way the real run did: open's own `stream disable` runs after the viewer's `stream enable`,
  // and the viewer's `stream status` runs after that disable.
  let enabled!: () => void;
  const viewerEnabled = new Promise<void>((r) => (enabled = r));
  let disabled!: () => void;
  const openDisabled = new Promise<void>((r) => (disabled = r));
  let openDisableSeen = false;
  const deps: BrowserDeps = {
    ...rig.deps,
    run: async (argv) => {
      if (isStream(argv, "disable") && !openDisableSeen) {
        openDisableSeen = true;
        await viewerEnabled;
        const r = await rig.fake.run(argv);
        disabled();
        return r;
      }
      if (isStream(argv, "status")) await openDisabled;
      const r = await rig.fake.run(argv);
      if (isStream(argv, "enable")) enabled();
      return r;
    },
  };
  const port = start({ hub: { browser: { deps: () => deps, scanMs: 50, reapMs: SLOW } } });
  const c = await client(port);
  const opening = openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller("abcdef123456"), deps);
  // The tile appears as soon as the session file exists; the page subscribes then, as the Browser page does.
  let id: string | null = null;
  for (let i = 0; i < 200 && !id; i++) {
    const { readSessions } = await import("../src/browser/browser.registry.ts");
    id = readSessions()[0]?.id ?? null;
    if (!id) await Bun.sleep(10);
  }
  expect(id).not.toBeNull();
  c.send({ type: "bsub", id, mode: "stage" });
  await opening;
  // Wait for whichever comes first: a frame (works) or an error (the bug).
  for (let i = 0; i < 150; i++) {
    if (c.frames.some((f) => f.type === "bframe" || f.type === "berror")) break;
    await Bun.sleep(20);
  }
  expect(c.frames.filter((f) => f.type === "berror")).toEqual([]);
  expect(c.frames.some((f) => f.type === "bframe")).toBe(true);
});
