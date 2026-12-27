import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ShellDrawer } from "../src/web/components/bgshell.drawer.tsx";
import { startPolling, SHELL_TAIL_MS } from "../src/web/lib/shells.client.ts";
import { expectedText } from "../src/web/lib/shells.view.ts";
import type { PollDoc, PollTimers } from "../src/web/lib/poll.visible.ts";
import type { ShellInfo } from "../src/host/shells.types.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");
const MIN = 60_000;
const CMD = "bun src/cli.ts eval run --quick --role coder";
const shell = (over: Partial<ShellInfo> = {}): ShellInfo => ({ taskId: "b1", cmd: CMD, cwd: "/work/app", startedBy: "manager", managerId: "m1", startedAt: T0, state: "ok", ...over });
const drawer = (shells: ShellInfo[], over: Partial<Parameters<typeof ShellDrawer>[0]> = {}) =>
  renderToStaticMarkup(<ShellDrawer taskId="b1" shells={shells} managerId="m1" readOnly={false} onClose={() => {}} {...over} />);

test("the drawer shows command, folder, who and why, task link, start, expected time and source", () => {
  const html = drawer([shell({ why: "Run the quick eval", task: { ref: "T-12", title: "Cheaper evals" }, expectedMs: 10 * MIN, expectSource: "declared", toolUseId: "tu1" })]);
  expect(html).toContain(CMD);
  expect(html).toContain("Copy command");
  expect(html).toContain("/work/app");
  expect(html).toContain("The manager · Run the quick eval");
  expect(html).toContain("T-12");
  expect(html).toContain("Cheaper evals");
  expect(html).toContain("view=tasks");
  expect(html).toContain("task=T-12");
  expect(html).toContain("10m (declared in the command)");
  expect(html).toContain("Show the call in the chat");
  expect(html).toContain("Loading…");
  expect(html).toContain('data-act="run"');
  expect(drawer([])).not.toContain('data-act="run"');
});

test("progress renders a bar with its numbers; none renders no bar", () => {
  const html = drawer([shell({ progress: { done: 7, total: 40, label: "coder-3" } })]);
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-valuenow="7"');
  expect(html).toContain("width:18%");
  expect(html).toContain("7 of 40 · coder-3");
  const bare = drawer([shell()]);
  expect(bare).not.toContain("progressbar");
  expect(bare).not.toContain("Task");
  expect(bare).not.toContain("Show the call");
  expect(bare).not.toContain("Expected");
});

test("Stop shows only to the owner and only while the command runs", () => {
  expect(drawer([shell()])).toContain("Stop command");
  expect(drawer([shell()], { readOnly: true })).not.toContain("Stop command");
});

test("a helper's command without output says so, names the helper and offers no Stop it cannot do", () => {
  const html = drawer([shell({ startedBy: "worker", helper: "Check the repo", toolUseId: "b1" })]);
  expect(html).toContain("A helper · Check the repo");
  expect(html).toContain("Live output isn&#x27;t available");
  expect(html).toContain("It shows as ended when the helper finishes.");
  expect(html).not.toContain("Loading…");
  expect(html).not.toContain("Stop command");
  expect(html).not.toContain("Show the call");
  expect(drawer([shell({ startedBy: "worker", toolUseId: "tu1", outputFile: "/x/tasks/b1.output" })])).toContain("Stop command");
});

test("the drawer names the helper as its card does, then its job and the call's why, each once", () => {
  const by = { startedBy: "worker" as const, helper: "coder", toolUseId: "tu1" };
  expect(drawer([shell({ ...by, helperJob: "Check the tests", why: "Start the server" })])).toContain("A helper · Cody · Check the tests · Start the server");
  expect(drawer([shell({ ...by, helperJob: "Start the server", why: "Start the server" })])).toContain("A helper · Cody · Start the server<");
});

test("a state word and a closed drawer", () => {
  expect(drawer([shell({ state: "very-late" })])).toContain("Running very late");
  expect(drawer([shell()], { taskId: null })).not.toContain(CMD);
  expect(drawer([], { taskId: "zz" })).toContain("no longer listed");
});

test("expected text names where the number came from", () => {
  expect(expectedText(shell({ expectedMs: 5 * MIN, expectSource: "history" }))).toBe("5m (from earlier runs)");
  expect(expectedText(shell({ expectedMs: 5 * MIN, expectSource: "class" }))).toBe("5m (typical for this kind of command)");
  expect(expectedText(shell())).toBeNull();
});

// A fake clock and a fake tab, so the poller is driven, not raced.
function rig(visible = true) {
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  const listeners: (() => void)[] = [];
  const doc: PollDoc & { visibilityState: string } = {
    visibilityState: visible ? "visible" : "hidden",
    addEventListener: (_t, fn) => { listeners.push(fn); },
    removeEventListener: (_t, fn) => { listeners.splice(listeners.indexOf(fn), 1); },
  };
  let n = 0;
  const t: PollTimers = { set: (fn, ms) => { const id = ++n; timers.push({ fn, ms, id }); return id; }, clear: (h) => { const i = timers.findIndex((x) => x.id === h); if (i >= 0) timers.splice(i, 1); } };
  const fire = async () => { const x = timers.shift(); x?.fn(); await Bun.sleep(0); };
  return { doc, t, timers, listeners, fire };
}

test("tail polling reads at once, then every 2 s, and stops for good when the drawer closes", async () => {
  const r = rig();
  const seen: string[] = [];
  let reads = 0;
  const stop = startPolling(async () => `out${++reads}`, (v) => seen.push(v), () => {}, SHELL_TAIL_MS, r.doc, r.t);
  await Bun.sleep(0);
  expect(seen).toEqual(["out1"]);
  expect(r.timers.map((x) => x.ms)).toEqual([SHELL_TAIL_MS]);
  await r.fire();
  await Bun.sleep(0);
  expect(seen).toEqual(["out1", "out2"]);
  stop();
  expect(r.timers).toHaveLength(0);
  expect(r.listeners).toHaveLength(0);
  expect(reads).toBe(2);
});

test("a hidden tab is not polled; a failed read is reported and the next tick still runs", async () => {
  const hidden = rig(false);
  const stopHidden = startPolling(async () => 1, () => {}, () => {}, SHELL_TAIL_MS, hidden.doc, hidden.t);
  expect(hidden.timers).toHaveLength(0);
  stopHidden();
  const r = rig();
  const errors: string[] = [];
  const seen: number[] = [];
  let n = 0;
  const stop = startPolling(async () => { if (++n === 1) throw new Error("boom"); return n; }, (v) => seen.push(v), (e) => errors.push((e as Error).message), SHELL_TAIL_MS, r.doc, r.t);
  await Bun.sleep(0);
  expect(errors).toEqual(["boom"]);
  await r.fire();
  await Bun.sleep(0);
  expect(seen).toEqual([2]);
  stop();
});
