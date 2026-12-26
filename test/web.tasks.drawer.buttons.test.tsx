import { expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { TaskDrawer } from "../src/web/components/tasks.drawer.tsx";
import * as sidePanel from "../src/web/components/side.panel.tsx";
import * as toaster from "../src/web/components/toaster.tsx";
import * as client from "../src/web/lib/tasks.client.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { Task, TaskDetail } from "../src/tasks/tasks.types.ts";

const managers = [{ id: "m1", callName: "Rafi", projectKey: "-p", status: "waiting", createdAt: "2026-12-01" }] as ManagerRow[];
const task = (over: Partial<Task>): Task => ({
  id: 2, parentId: null, project: "-p", cwd: "/p", managerId: "m1", scope: "-p", title: "Send welcome mail", body: "", status: "blocked", why: null, priority: 2, source: "owner", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: 0, startedAt: null, doneAt: null, ...over,
});

/** Draws the drawer of one task, runs `use` against it, and puts everything back. */
async function withDrawer(over: Partial<Task>, use: (press_: (label: string) => Promise<void>) => Promise<void>): Promise<void> {
  const restore = installTinyDom();
  // The tiny page has no modal dialog: the panel's children are drawn as they are.
  const panel = spyOn(sidePanel, "SidePanel").mockImplementation(({ children }) => createElement("aside", null, children));
  // Nor the toast region: a toast is drawn as its text and its one button.
  const toast = spyOn(toaster, "Toast").mockImplementation(({ children, action }) => createElement("p", null, children, action && createElement("button", { onClick: action.onClick }, action.label)));
  const read = spyOn(client, "fetchTask").mockImplementation(async () => ({ task: task(over), history: [], historyNext: null, runs: [], evidence: [], subtasks: [], bounces: 0 }) as unknown as TaskDetail & { historyNext: null });
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(createElement(TaskDrawer, { taskId: 2, onClose() {}, readOnly: false, taskHref: () => "#", chatHref: () => "#", onChanged() {}, now: 0, managers })));
    await Bun.sleep(20);
    await use(async (label) => { flushSync(() => press(box, label)); await Bun.sleep(20); });
  } finally {
    root.unmount();
    await Bun.sleep(20);
    read.mockRestore();
    panel.mockRestore();
    toast.mockRestore();
    restore();
  }
}

test("Unblock moves the task to To do and Undo blocks it again", async () => {
  const set = spyOn(client, "setStatus").mockImplementation(async () => ({}) as never);
  try {
    await withDrawer({}, async (tap) => {
      await tap("Unblock");
      expect(set.mock.calls).toEqual([[2, "todo", "blocked"]]);
      await tap("Undo");
      expect(set.mock.calls[1]).toEqual([2, "blocked", "todo", true]);
    });
  } finally {
    set.mockRestore();
  }
});

test("Give to sends the task to that manager", async () => {
  const assign = spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never }));
  try {
    await withDrawer({ status: "todo", managerId: null }, async (tap) => {
      await tap("Give to Rafi");
      expect(assign.mock.calls).toEqual([[2, "m1", null]]);
    });
  } finally {
    assign.mockRestore();
  }
});
