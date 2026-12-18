import { expect, test } from "bun:test";
import { deleteBlock } from "../src/web/lib/browser.view.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";

// QC T-400 re-QC (qc-12): the Profiles section said "In use by manager. ..." while the live card said the call name.
// Expected: the call name (else the persona nickname), or "you" when the owner started it; never the agent type "manager".
const live = (over: Partial<BrowserSession> = {}): BrowserSession => ({
  id: "b-ab12cd34-1", owner: { callerId: "ab12cd34", agent: "manager", task: "t" }, profile: "qc12", clone: null, streamPort: 9222, daemonPid: 1,
  createdAt: 1, lastBeat: 2, lastAction: "", url: "", control: "agent", attention: null, headed: false,
  startedBy: "agent", attached: null, login: false, chat: "ab12cd34", ...over,
} as BrowserSession);
const max = { id: "ab12cd34", callName: "Max", agent: "manager", animal: null, cwd: "/tmp/p" } as never;

test("a profile in use by a manager session names the manager by call name", () => {
  expect(deleteBlock({ name: "qc12" } as never, [live()], [max])).toBe("In use by Max. End that session on the Live tab first.");
});

test("without a listed manager it falls back to the persona nickname, never the agent type", () => {
  expect(deleteBlock({ name: "qc12" } as never, [live()], [])).not.toMatch(/In use by manager\b/);
});

test("an owner-started session with nobody attached reads 'you'", () => {
  const s = live({ startedBy: "owner", chat: undefined, owner: { callerId: null, agent: "owner", task: "" } } as never);
  expect(deleteBlock({ name: "qc12" } as never, [s], [max])).toContain("In use by you.");
});
