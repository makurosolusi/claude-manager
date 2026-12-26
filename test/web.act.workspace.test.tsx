import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { WorkerChip } from "../src/web/components/workspace.activity.tsx";
import { NowBody, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { RowMeta, StateMark } from "../src/web/components/workspace.projects.mark.tsx";
import { TrayItemView } from "../src/web/components/workspace.tray.tsx";
import type { TrayItem } from "../src/web/lib/workspace.tray.ts";
import { activityOf } from "../src/web/lib/workspace.turn.ts";

const SPINNING = /animate-(spin|ping|pulse)/;
const acts = (html: string) => [...html.matchAll(/data-act="(\w+)"/g)].map((m) => m[1]);

const speaker = { manager: true, role: "manager", title: "Manager", call: "Max" } as RunData["speaker"];
const run: RunData = { speaker, live: true, mood: "planning", label: "planning", bots: [], shells: [], shellInfos: [] };
const helper = { taskId: "w1", type: "coder", status: "running", startedAt: "2026-01-01T00:00:00Z", description: "x", lastTool: "Edit" } as WorkerView;

describe("activity pictures in the workspace", () => {
  test("a chat row's state is the shared badge: waiting nudges, working turns, failed stands still; no spinner or pulse", () => {
    for (const [mark, motion] of [["waiting", "nudge"], ["working", "work"], ["failed", undefined]] as const) {
      const html = renderToStaticMarkup(<RowMeta mark={mark} words="x" at={null} />);
      expect(html.match(/class="state-badge/g)).toHaveLength(1);
      expect(/data-motion="(\w+)"/.exec(html)?.[1]).toBe(motion);
      expect(html).not.toMatch(SPINNING);
    }
  });

  test("a mark that stands alone keeps its name", () => {
    expect(renderToStaticMarkup(<StateMark mark="waiting" alone />)).toContain('aria-label="Waiting for you"');
  });

  test("a helper editing a file carries `write` on its face, once", () => {
    const [bot] = activityOf(true, [helper], []).bots;
    for (const layout of ["row", "chip"] as const) {
      const html = renderToStaticMarkup(<WorkerChip bot={bot!} layout={layout} />);
      expect(acts(html).filter((a) => a !== "write")).toEqual([]);
      expect(acts(html).length).toBeGreaterThan(0);
      expect(html).not.toMatch(SPINNING);
    }
  });

  test("the manager's row has one sign: the badge on its face", () => {
    const html = renderToStaticMarkup(<NowBody run={{ ...run, waiting: true }} />);
    // The face carries data-act on its wrapper and on the picture inside the badge: one badge.
    expect(html.match(/act-badge/g)).toHaveLength(1);
    expect(new Set(acts(html))).toEqual(new Set(["you"]));
    expect(html).toContain("Waits for you");
    expect(html).not.toMatch(SPINNING);
  });

  test("a minimized chat that needs the owner rings, a working one thinks", () => {
    for (const [status, act] of [["needs", "you"], ["working", "think"]] as const) {
      const item: TrayItem = { id: "c", root: "r", title: "t", where: "w", status, unread: false, line: "l" };
      const html = renderToStaticMarkup(<TrayItemView item={item} onRestore={() => {}} onClose={() => {}} />);
      expect(acts(html)).toEqual([act]);
      expect(html).not.toMatch(SPINNING);
    }
  });
});
