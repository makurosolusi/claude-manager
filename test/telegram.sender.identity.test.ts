import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { nodeTools } from "../src/nodes/nodes.mcp.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { dueMilestones, markChannelReady, MILESTONE_BATCH_MS } from "../src/telegram/telegram.milestone.ts";
import { senderHeader } from "../src/telegram/telegram.sender.ts";
import { asMarkdown } from "../src/telegram/telegram.text.ts";
import { useTempHome } from "./test.home.ts";
import { writeRole } from "./nodes.test.fixture.ts";

// Every Telegram message names its sender manager from the host registry: line 1 "<machine> · <project>", line 2 the identity.

const ctx = useTempHome();
const MID = "731dc1fb-0922-4035-b3c2-9260ed6af2e1"; // test-only
const V = `v${pkg.version}`;

/** A project folder `<home>/work/<name>` with a git HEAD on `branch` (none when null). */
function repo(name: string, branch: string | null): string {
  const dir = join(ctx.home, "work", name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  if (branch) writeFileSync(join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  return dir;
}
const register = (id: string, cwd: string, over: Partial<ManagerRecord> = {}) =>
  saveState({ version: 1, managers: [{ id, cwd, createdAt: "2026-01-01", restarts: [], ...over } as unknown as ManagerRecord], pins: {} });
const logsOf = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => void lines.push(l) };
};
/** The milestone text the host would send for what the outbox holds now. */
function sent(log?: (l: string) => void): string {
  const db = openNodesDb();
  try {
    return dueMilestones(db, "office", Date.now() + MILESTONE_BATCH_MS, log)!.text;
  } finally {
    db.close();
  }
}

test("node_report from this repo's manager, with no project in its deps, is prefixed with its registered project", async () => {
  writeRole("office");
  const cwd = repo("claude-manager", "fix/milestone-prefix-sender");
  register(MID, cwd);
  const db = openNodesDb();
  markChannelReady(db, Date.now());
  db.close();
  const tool = nodeTools({ managerId: MID, call: async () => ({}), loadConfig: async () => ({}) as never })[0]!;
  const res = await tool.handler({ kind: "done", title: "ok", telegram: "release done", milestone: true });
  expect(res.isError).not.toBe(true);
  const { lines, log } = logsOf();
  expect(sent(log)).toBe(asMarkdown(`**office · claude-manager**\n\`claude-manager · id 731dc1fb · office · ${V} · fix/milestone-prefix-sender\`\nrelease done`));
  expect(lines).toEqual([]);
});

test("an old row with no project but a known manager is named from the registry; the owner's name wins and a manager in another project differs", () => {
  writeRole("office");
  register(MID, repo("panel-termux", "main"), { name: "Panel lead" });
  const db = openNodesDb();
  markChannelReady(db, Date.now());
  appendReport(db, { kind: "done", title: "a", telegram: "old row", managerId: MID });
  db.close();
  expect(sent()).toBe(asMarkdown(`**office · panel-termux**\n\`Panel lead · id 731dc1fb · office · ${V} · main\`\nold row`));
});

test("a field that is not known is left out of line 2, never shown as unknown", () => {
  register(MID, repo("shop", null)); // no branch to read
  const h = senderHeader({ machine: "office", managerId: MID }, () => {});
  expect(h.identity).toBe(`shop · id 731dc1fb · office · ${V}`);
  expect(h.identity).not.toContain("unknown");
  expect(senderHeader({ machine: "office" }).identity).toBe(`office · ${V}`);
});

test("a manager that is not in the registry and has no cwd stays '(project unknown)' with the bug line", () => {
  writeRole("office");
  register("someone-else", repo("shop", "main"));
  const db = openNodesDb();
  markChannelReady(db, Date.now());
  appendReport(db, { kind: "alert", title: "a", telegram: "lost", managerId: MID });
  db.close();
  const { lines, log } = logsOf();
  expect(sent(log)).toBe(asMarkdown(`**office · (project unknown)**\n\`id 731dc1fb · office · ${V}\`\nlost`));
  expect(lines).toHaveLength(1);
});

test("a host alert's line 2 is 'host · v<version>'; a relayed node report names the node and skips this host's registry", () => {
  expect(senderHeader({ machine: "office", project: "connections", host: true }).identity).toBe(`host · ${V}`);
  register(MID, repo("claude-manager", "main"));
  const relay = senderHeader({ machine: "noc-1", project: "shop", managerId: MID, remote: true });
  expect(relay).toEqual({ prefix: "noc-1 · shop", identity: "node noc-1 · id 731dc1fb" });
});
