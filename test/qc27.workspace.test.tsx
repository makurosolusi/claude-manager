// QC 27 (T-1053). Known bugs, kept as test.todo so the suite stays green. `bun test --todo test/qc27.workspace.test.tsx` shows
// them red; the fix turns each `test.todo` into `test`. The assertions are the behaviour the owner expects, not a chosen fix.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { SessionLine } from "../src/web/components/workspace.dock.session.tsx";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// "Needs you" lists every open task whose assignee is "owner" and has no open question (needs.host.ts `parked`).
// After "Send back" the task goes to In progress but stays on him, so the card stays in "Needs you" as if nothing happened.
test.todo("a request he sent back no longer waits for him", () => {
  const d = mkdtempSync(join(tmpdir(), "qc27-"));
  dirs.push(d);
  const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => 1000, everyMs: 3_600_000 });
  t.dispose();
  const { task } = upsertTask(t.db!, { project: "-tmp-proj", cwd: "/tmp/proj", title: "new colours", source: "owner", kind: "request", status: "review", assigneeName: "owner" }, "host", 1000);
  const status = t.handlers["tasks.status"] as (a: TasksVerbs["tasks.status"]["args"], c: unknown) => unknown;
  status({ id: task.id, status: "in_progress", from: "review", by: "owner:loopback" }, {});
  expect(getTask(t.db!, task.id)!.assigneeName).not.toBe("owner");
});

// The Overview's first line reads "memory 90%": that is what is LEFT, and reads like "90% full".
test.todo("the memory number says it is what is left", () => {
  const html = renderToStaticMarkup(createElement(SessionLine, { session: { model: "claude-opus-4-7", usedPct: 10, costUsd: 0.42 } }));
  const line = html.slice(0, html.indexOf("</summary>")).replace(/<[^>]+>/g, "");
  expect(line).toMatch(/90% (memory )?(left|free)|(left|free)[^·]*90%/);
});
