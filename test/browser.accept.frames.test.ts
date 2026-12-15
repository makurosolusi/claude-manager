import { afterEach, beforeEach, expect, test } from "bun:test";
import { openSession } from "../src/browser/browser.session.ts";
import type { Runner } from "../src/browser/browser.runner.ts";
import { openUpstream } from "../src/server/browser.frames.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// Wave 4 acceptance finding: real agent-browser 0.45.1 (Chrome 159, --window-size=1440,900) sends status
// viewportWidth/Height 1280x720 (its own default) but its frames carry the REAL page size in metadata.deviceWidth/Height
// (1440x813). The stage maps the owner's clicks with the bframe w x h, so with 1280x720 every click lands off target.
// Expected: bframe w/h equal the frame's device size. This test fails until the broker uses the frame metadata.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const REAL_STATUS = { connected: true, engine: "chrome", recording: false, screencasting: true, type: "status", viewportHeight: 720, viewportWidth: 1280 };
const REAL_FRAME = { type: "frame", seq: 1, data: "AAAA", metadata: { deviceHeight: 813, deviceWidth: 1440, offsetTop: 0, pageScaleFactor: 1, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: 1 } };

test("bframe w and h are the real page size (frame metadata), not the status default 1280x720", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
  const stream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no")),
    websocket: { open: (ws) => { ws.send(JSON.stringify(REAL_STATUS)); ws.send(JSON.stringify(REAL_FRAME)); }, message() {} },
  });
  const status: Runner = async (argv) =>
    argv.includes("stream") && argv[argv.indexOf("stream") + 1] === "status"
      ? { code: 0, out: JSON.stringify({ success: true, data: { enabled: true, port: stream.port } }), err: "" }
      : rig.fake.run(argv);
  const frames: { w: number; h: number }[] = [];
  const got = Promise.withResolvers<void>();
  const up = await openUpstream(s.id, status, { frame: (json) => { frames.push(JSON.parse(json)); got.resolve(); }, ended: () => {} });
  try {
    await Promise.race([got.promise, Bun.sleep(3000)]);
    expect(frames[0]).toMatchObject({ w: 1440, h: 813 });
  } finally {
    await up.stop();
    stream.stop(true);
  }
});
