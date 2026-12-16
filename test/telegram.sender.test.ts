import { expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { reportTextOnNode } from "../src/host/connection.announce.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { dueMilestones, markChannelReady, MILESTONE_BATCH_MS, ownerAlert } from "../src/telegram/telegram.milestone.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import { PROJECT_UNKNOWN, senderPrefix } from "../src/telegram/telegram.sender.ts";
import { asMarkdown } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// Every Telegram message a manager triggers names the machine and the project: "office · panel-termux", through one helper.

useTempHome();
const T0 = 1_800_000_000_000; // test-only clock
const logsOf = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => void lines.push(l) };
};

test("the prefix names the machine and the project of a manager in another project", () => {
  expect(senderPrefix({ machine: "office", project: "panel-termux" })).toBe("office · panel-termux");
  expect(senderPrefix({ machine: "office", project: "/work/panel-termux", cwd: "/work/other" })).toBe("office · panel-termux");
});

test("without a project the folder of the manager's cwd names it", () => {
  const { lines, log } = logsOf();
  expect(senderPrefix({ machine: "office", cwd: "/work/shop/" }, log)).toBe("office · shop");
  expect(lines).toEqual([]);
});

test("with neither, the prefix says the project is unknown and a bug line is logged, never just the machine", () => {
  const { lines, log } = logsOf();
  expect(senderPrefix({ machine: "office", project: "", cwd: null }, log)).toBe(`office · ${PROJECT_UNKNOWN}`);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith("bug:");
  expect(lines[0]).toContain("office");
});

test("path: a milestone is sent under its sender's project, one project per message", () => {
  joinRole("office", { id: "p1", name: "laptop" });
  const db = openNodesDb();
  try {
    markChannelReady(db, T0);
    appendReport(db, { kind: "done", title: "a", telegram: "release done", project: "/work/panel-termux" }, T0);
    appendReport(db, { kind: "done", title: "b", telegram: "docs done", project: "/work/shop" }, T0 + 1);
    const { lines, log } = logsOf();
    const first = dueMilestones(db, "office", T0 + MILESTONE_BATCH_MS, log);
    expect(first!.text).toBe(asMarkdown(`**office · panel-termux**\n\`office · v${pkg.version}\`\nrelease done\n+1 update lagi menyusul`)); // the shop report follows in its own message
    expect(first!.text).not.toContain("docs done");
    expect(lines).toEqual([]);
  } finally {
    db.close();
  }
});

test("path: a milestone whose report has no project is sent as unknown and logs the bug", () => {
  joinRole("office", { id: "p1", name: "laptop" });
  const db = openNodesDb();
  try {
    markChannelReady(db, T0);
    appendReport(db, { kind: "alert", title: "a", telegram: "all out" }, T0);
    const { lines, log } = logsOf();
    expect(dueMilestones(db, "office", T0 + MILESTONE_BATCH_MS, log)!.text).toBe(asMarkdown(`**office · ${PROJECT_UNKNOWN}**\n\`office · v${pkg.version}\`\nall out`));
    expect(lines).toHaveLength(1);
  } finally {
    db.close();
  }
});

test("path: a node's outage report is labelled as a host report, not an unknown project", () => {
  joinRole("office", { id: "p1", name: "laptop" });
  const db = openNodesDb();
  try {
    markChannelReady(db, Date.now()); // the host's owner channel polled, so the report is queued as a milestone
    expect(reportTextOnNode("alert", "Every Claude connection is exhausted", "chats wait")).toBe(true);
    const { lines, log } = logsOf();
    const at = Date.now() + MILESTONE_BATCH_MS;
    expect(dueMilestones(db, "office", at, log)!.text).toStartWith(asMarkdown("**office · connections**\n`office · v"));
    expect(lines).toEqual([]);
  } finally {
    db.close();
  }
});

test("path: a host alert (connections out) carries the machine too", () => {
  const pushed: string[] = [];
  const d = { sendable: () => true, push: (t: string) => (pushed.push(t), "queued" as const), now: () => T0, isNode: () => false, nodeName: () => "office" };
  expect(ownerAlert(d, "All Claude connections are out.", "Chats wait.")).toBe("queued");
  expect(pushed[0]).toStartWith(asMarkdown(`**office · connections**\n\`host · v${pkg.version}\`\nAll Claude connections are out.`));
});

test("path: a node's report relayed by the laptop (ask, blocker, alert, done) names the node and the project", () => {
  const pushed: OutItem[] = [];
  const { lines, log } = logsOf();
  const n = createNotifier({
    push: (i) => (pushed.push(i), true), issue: () => "nonce", settings: () => TELEGRAM_DEFAULTS, afk: () => false, watching: () => false,
    nameOf: (id) => id, inQuiet: () => false, now: () => T0, log,
  });
  const it = (id: string, kind: "ask" | "blocker" | "alert" | "done", project?: string) => ({ id, v: 1 as const, kind, title: `t ${id}`, body: "", refs: [], createdAt: 1, rowid: 1, ...(project ? { project } : {}) });
  n.onNodeReports("office", [it("1", "ask", "panel-termux"), it("2", "blocker", "panel-termux"), it("3", "alert", "shop"), it("4", "done", "shop"), it("5", "done")]);
  expect(pushed.map((p) => p.text.split("]")[0])).toEqual([
    "[office · panel-termux, unverified", "[office · panel-termux, unverified", "[office · shop, unverified", "[office · shop, unverified", `[office · ${PROJECT_UNKNOWN}, unverified`,
  ]);
  expect(lines).toHaveLength(1);
});
