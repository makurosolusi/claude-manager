import { afterEach, beforeEach, expect, test } from "bun:test";
import { openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Wave 1 acceptance bug: the session file is written before the launch finishes (browser.session.ts claimSession), so
// the Browser page shows the tile and subscribes while `open` is still running. A viewer's `stream enable` that
// interleaved with open's own `stream disable` ended the view with "stream status gave no port; ... Streaming is not
// enabled for this session". The viewer therefore runs no stream command until the open is done (browser.upstream.ts).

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

test("a viewer that subscribes while open is still running gets a live view, not an error", async () => {
  // The open and the viewer get their own deps, so each stream command is known to be whose.
  const calls: string[] = [];
  const release = Promise.withResolvers<void>();
  let held = false;
  const openDeps: BrowserDeps = {
    ...rig.deps,
    run: async (argv) => {
      if (!argv.includes("stream") || !argv.includes("disable")) return rig.fake.run(argv);
      held = true;
      await release.promise;
      const r = await rig.fake.run(argv);
      calls.push("open: stream disable");
      return r;
    },
  };
  const viewerDeps: BrowserDeps = {
    ...rig.deps,
    run: async (argv) => {
      if (argv.includes("stream")) calls.push(`viewer: ${argv.slice(2).join(" ")}`);
      return rig.fake.run(argv);
    },
  };
  const port = start({ hub: { browser: { deps: () => viewerDeps, scanMs: 50, reapMs: SLOW } } });
  const c = await client(port);
  const opening = openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller("abcdef123456"), openDeps);
  opening.catch(() => {}); // awaited below
  await until(() => held);
  // The tile appears as soon as the session file exists; the page subscribes then, as the Browser page does.
  const id = readSessions()[0]!.id;
  c.send({ type: "bsub", id, mode: "stage" });
  await c.wait("bstate"); // the feed has the viewer
  await Bun.sleep(300); // test-only: a viewer that did not wait would have run its commands by now
  release.resolve();
  await opening;
  await c.wait("bframe");
  expect(c.frames.filter((f) => f.type === "berror")).toEqual([]);
  expect(calls).toEqual(["open: stream disable", "viewer: stream enable", "viewer: stream status --json"]);
});
