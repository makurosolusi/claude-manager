// A finished request whose chat is gone: nobody else can check it, so the Tasks strip must not say its manager does.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AttentionStrip } from "../src/web/components/tasks.attention.tsx";
import { attention } from "../src/web/lib/tasks.signals.ts";
import { yourCheckText } from "../src/web/lib/tasks.verdict.ts";
import { REVIEW_STALE_MS, type TaskListItem } from "../src/tasks/tasks.types.ts";

const NOW = 100 * REVIEW_STALE_MS;
const request: TaskListItem = {
  id: 2, parentId: null, project: "/p", cwd: "/p", managerId: "removed-chat", scope: "removed-chat:0", title: "Align the three settings pages", body: "", status: "review", why: null, priority: 2,
  source: "owner", extId: null, assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: NOW - 60_000,
  startedAt: null, doneAt: null, runs: 0, tokens: null, subtasks: 0, subtasksDone: 0,
  // What the host says of it once its chat is gone.
  yourCheck: true,
};

test("case E: the For the team strip does not say a removed chat's manager is checking a finished request", () => {
  const signals = attention([request], [], NOW);
  const html = renderToStaticMarkup(createElement(AttentionStrip, { signals, now: NOW, readOnly: false, href: () => "#", open: [], onChanged: () => {}, managers: [] }));
  expect(html).not.toContain("The manager is checking it");
  expect(html).not.toContain("The manager checks it");
  expect(html).toContain(yourCheckText());
});
