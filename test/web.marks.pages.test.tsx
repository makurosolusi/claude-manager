import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelBadge } from "@/components/model.badge.tsx";
import { ProjectTag, StatusDot } from "@/components/session.row.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { jobStatusIcon, PRIORITY_ICON } from "@/lib/icon.map.ts";
import { ArrowDown, ArrowUp, BellRing, CircleCheck, CirclePause, Clock } from "lucide-react";

const html = renderToStaticMarkup;

describe("marks on the pages", () => {
  test("a project chip carries the folder and keeps the name cut", () => {
    const out = html(<ProjectTag cwd="/home/u/acme/a-very-long-project-name-indeed" />);
    expect(out).toContain("lucide-folder-git-2");
    expect(out).toContain("truncate");
    expect(out).toContain("18ch");
  });

  test("a model badge shows its family's picture in place of the dot", () => {
    const out = html(<ModelBadge model="claude-opus-4-7" />);
    expect(out).toContain('data-family="opus"');
    expect(out).toContain("lucide-gem");
    expect(out).not.toContain("size-2 ");
    expect(html(<ModelBadge model="mystery-model" />)).toContain("lucide-cpu");
  });

  test("an ended session's ring is a check with the same spoken label", () => {
    const out = html(<StatusDot lastTs={null} now={0} />);
    expect(out).toContain("lucide-circle-check");
    expect(out).toContain('aria-label="Ended"');
  });

  test("task priority has an arrow, the assignee a bot", () => {
    const task = { priority: 0 as const, assigneeName: "Ana", unverified: false, status: "todo" as const, updatedAt: 0 };
    const out = html(<TaskChips t={task} now={0} />);
    expect(out).toContain("lucide-arrow-up");
    expect(out).toContain("lucide-bot");
    expect(html(<TaskChips t={{ ...task, priority: 3 }} now={0} />)).toContain("lucide-arrow-down");
    expect([PRIORITY_ICON[1], PRIORITY_ICON[3]]).toEqual([ArrowUp, ArrowDown]);
  });

  test("a job's state picks its picture", () => {
    expect(jobStatusIcon({ status: "active" })).toBe(Clock);
    expect(jobStatusIcon({ status: "done" })).toBe(CircleCheck);
    expect(jobStatusIcon({ status: "paused" })).toBe(CirclePause);
    expect(jobStatusIcon({ status: "active", waitingForOk: true })).toBe(BellRing);
  });
});
