import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LayerChips } from "@/components/claude.tabs.tsx";
import { ModelBadge } from "@/components/model.badge.tsx";
import { PeopleList } from "@/components/project.detail.sections.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { BoardPicker } from "@/components/workspace.board.picker.tsx";
import type { RowStatus, StatusKey } from "@/lib/managers.status.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ProjectTag, StatusDot } from "@/components/session.row.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { ProjectRow } from "@/components/workspace.projects.row.tsx";
import { WorkspaceRail } from "@/components/workspace.rail.tsx";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { jobStatusIcon, PRIORITY_ICON } from "@/lib/icon.map.ts";
import { ArrowDown, ArrowUp, BellRing, CircleCheck, CirclePause, Clock } from "lucide-react";

import { keepChatsOpen } from "./chats.open.ts";

keepChatsOpen();
const html = renderToStaticMarkup;
const root = { id: "/p/acme", name: "acme", path_display: "/p/acme" };
const recents = { live: [], past: [], loaded: true, more: false, loadMore: () => {} };
const node = { root, git: undefined, chats: [], worktrees: [], hiddenNodes: [], markers: { unread: 0 }, costToday: 0, at: null, live: false, synthetic: false, pinned: false } as unknown as ProjectNode;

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

  test("a state badge without a picture does not compile", () => {
    // @ts-expect-error neither icon nor lead
    const bare = <ToneBadge tone="info">x</ToneBadge>;
    const fine = [<ToneBadge icon={null}>3</ToneBadge>, <ToneBadge icon={Clock}>due</ToneBadge>, <ToneBadge lead={<b />}>Ana</ToneBadge>];
    expect([bare, ...fine].map((b) => html(b).includes("<span"))).toEqual([true, true, true, true]);
  });

  test("the heading over a project's chats has the folder before the name, spoken as before", () => {
    const out = html(<WorkspaceRail roots={[root]} root={root} chatId={undefined} recents={recents} onNavigate={() => {}} />);
    const heading = out.match(/<h2[^>]*>.*?<\/h2>/g)!.find((h) => h.includes("Chats in </span>"))!;
    expect(heading).toMatch(/lucide-folder-git-2[^>]*size-3 shrink-0.*<\/svg><span class="min-w-0 truncate">acme<\/span>/);
  });

  test("a project row has the folder, a worktree only its branch, a group neither", () => {
    const row = (over: Partial<ProjectNode>, worktree?: boolean) =>
      html(<ProjectRow node={{ ...node, ...over }} level={1} selected={undefined} now={0} h={{ focusId: null, onFocusItem: () => {}, onOpen: () => {}, onMenu: () => {} }} worktree={worktree} />);
    expect(row({})).toMatch(/lucide-folder-git-2[^>]*>(?:(?!<span).)*<\/svg><span class="min-w-0 truncate text-foreground font-semibold">acme/);
    const branch = row({ git: { branch: "feature/x", dirty: false } as ProjectNode["git"] }, true);
    expect(branch).toContain("lucide-git-branch");
    expect(branch).not.toContain("lucide-folder-git-2");
    expect(row({ synthetic: true })).not.toContain("lucide-folder-git-2");
  });

  test("a changed worktree shows its branch picture once", () => {
    const git = { branch: "feature/x", dirty: true } as ProjectNode["git"];
    const out = html(<ProjectRow node={{ ...node, git }} level={1} selected={undefined} now={0} h={{ focusId: null, onFocusItem: () => {}, onOpen: () => {}, onMenu: () => {} }} worktree />);
    expect(out).toContain("Uncommitted");
    expect(out.match(/lucide-git-branch/g)).toHaveLength(1);
  });

  test("an ended chat, a stopped one, a paused one and a sleeping one each have their own picture", () => {
    const pill = (key: StatusKey, tone: RowStatus["tone"] = "neutral") => html(<StatusPill status={{ key, label: key, tone }} />);
    expect(pill("ended")).toContain("lucide-circle-check");
    expect(pill("stopped")).toContain("lucide-circle-stop");
    expect(pill("stopped", "danger")).toContain('data-act="failed"');
    expect(pill("paused", "warning")).toContain('data-act="paused"');
    expect(pill("sleeping")).toContain('data-act="asleep"');
  });

  test("a project's people: a suspended manager sleeps, an exited one has the check", () => {
    const person = (status: ManagerRow["status"]) => html(<PeopleList managers={[{ id: status, agent: "coder", status } as ManagerRow]} agents={[]} root="/p" />);
    expect(person("suspended")).toContain('data-act="asleep"');
    expect(person("exited")).toContain("lucide-circle-check");
    expect(person("exited")).not.toContain("data-act=");
  });

  test("a picked project is named with its folder wherever it is offered", () => {
    expect(html(<LayerChips project={{ name: "acme", path_display: "~/acme" }} />)).toContain("lucide-folder-git-2");
    expect(html(<BoardPicker tag="a" projects={[{ ...node, doc: undefined, tags: [] } as unknown as ProjectNode]} onPick={() => {}} onClose={() => {}} />)).toContain("lucide-folder-git-2");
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
