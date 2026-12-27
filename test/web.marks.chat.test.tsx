import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { ApprovalMark } from "../src/web/components/approval.parts.tsx";
import { ManagerMenu } from "../src/web/components/workspace.mention.menu.tsx";
import { WorkerTree } from "../src/web/components/workspace.worker.tree.tsx";
import type { DeviceSection } from "../src/web/lib/workspace.mention.manager.ts";

// A picture stands before a helper's state, an approval and a person's presence (docs/plans/marks-everywhere.md).

const badge = (status: WorkerView["status"]) => renderToStaticMarkup(
  <WorkerTree list={[{ taskId: "t", agentId: null, type: "coder", description: "", status, by: null, startedAt: "2026-01-01T00:00:00Z", lastTool: "Bash", unsafe: false, transcriptPath: null }]} ctx={{ workers: null }} />,
);

const menu = (online: boolean) => {
  const group: DeviceSection = { key: "d", device: "office", face: "office", trust: null, presence: online ? "online" : "seen 2 h ago", online, waiting: null, projects: [] };
  return renderToStaticMarkup(<ManagerMenu listId="l" groups={[group]} lines={[]} active={0} onPick={() => {}} onHover={() => {}} />);
};

describe("a helper's badge", () => {
  test("moves only while the helper works", () => {
    expect(badge("running")).toMatch(/data-act="run" aria-hidden/);
    expect(badge("failed")).toContain('data-act="failed" data-still="true"');
    expect(badge("completed")).toContain('data-act="done" data-still="true"');
  });

  test("a stopped helper has the stop picture", () => {
    expect(badge("stopped")).toContain("lucide-circle-stop");
  });
});

describe("an approval", () => {
  test("a permission has the checked shield, a question keeps the plain one, each once", () => {
    const permission = renderToStaticMarkup(<ApprovalMark />);
    expect(permission.split("<svg").length - 1).toBe(1);
    expect(permission).toContain("lucide-shield-check");
    expect(renderToStaticMarkup(<ApprovalMark label="Question" />)).not.toContain("lucide-shield-check");
  });
});

describe("a presence row", () => {
  test("online and offline each have their picture", () => {
    expect(menu(true)).toMatch(/lucide-wifi [^"]*text-tone-success-fg/);
    expect(menu(true)).not.toContain('data-act="offline"');
    expect(menu(false)).toContain('data-act="offline" data-still="true"');
    expect(menu(false)).not.toContain("bg-muted-foreground/40");
  });
});
