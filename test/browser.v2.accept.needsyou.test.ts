import { expect, test } from "bun:test";
import { needsYouReason, statusOf, type BrowserSession } from "../src/web/lib/browser.view.ts";

/** An owner-started session as GET /api/browser/sessions sent it in the real run (fields copied from that response). */
const ownerSession = (over: Partial<BrowserSession> = {}): BrowserSession => ({
  id: "b-owner-2", owner: { callerId: null, agent: "owner", task: "" }, profile: "acc", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 2, lastAction: "screenshot", url: "127.0.0.1:50955/long", control: "owner", attention: null, headed: false,
  startedBy: "owner", attached: null, login: false, ...over,
});

// Wave 1 acceptance bug: on an owner-started browser the owner holds control from the start, so an attached agent's
// `browser needs-you "..."` is stored (API needsYou set) but the tile hides it: needsYouReason and statusOf drop
// attention whenever control is "owner" (src/web/lib/browser.view.ts:16 and :55-56). Seen on real Chrome: the tile
// said "Paused" with no "Needs you" line, before and after a reload, while the agent's `browser wait` was blocking.

const asked = () => ownerSession({ attached: { callerId: null, agent: "coder" }, attention: "please confirm the long page" });

test("an attached agent's needs-you shows on an owner-started tile", () => {
  expect(needsYouReason(asked())).toBe("please confirm the long page");
});

test("the pill of an owner-started tile whose attached agent asks for the owner says Needs you", () => {
  expect(statusOf(asked()).label).toBe("Needs you");
});
