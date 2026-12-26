import { describe, expect, test } from "bun:test";
import { Hammer } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow, RequestState } from "../src/tasks/requests.types.ts";
import { rowFacts, SENTENCE } from "../src/web/components/requests.row.tsx";
import { SmartRow } from "../src/web/components/smart.row.tsx";
import { StateBadge } from "../src/web/components/state.badge.tsx";
import { LOOK, TaskRow } from "../src/web/components/workspace.dock.work.row.tsx";
import { sectionOf, type Section } from "../src/web/lib/requests.smart.ts";
import { TASK_SECTIONS } from "../src/web/lib/tasks.smart.ts";

// T-1793: a state badge instead of the coloured line, one colour per state.

const NOW = Date.now();
const DAY = 86_400_000;
const row = (state: RequestState, idle = 0): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "item", label: null, state, status: "in_progress",
  askedAt: NOW - 5 * DAY, updatedAt: NOW - idle, movedAt: NOW - idle, closedAt: null,
  done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
});

describe("StateBadge", () => {
  const badge = (motion?: "work" | "nudge") => renderToStaticMarkup(createElement(StateBadge, { tone: "info", Icon: Hammer, motion }));

  test("is hidden from screen readers and moves only for work and nudge", () => {
    expect(badge()).toContain('aria-hidden="true"');
    expect(badge()).not.toContain("data-motion");
    expect(badge()).not.toContain("state-arc");
    expect(badge("work")).toContain('data-motion="work"');
    expect(badge("work")).toContain("state-arc");
    expect(badge("nudge")).toContain('data-motion="nudge"');
    expect(badge("nudge")).not.toContain("state-arc");
  });
});

describe("one tone per state, the one of the filter it is counted under", () => {
  // The kind whose tone and icon each part of the bar takes.
  const BAR: Partial<Record<Section, keyof typeof SENTENCE>> = { needs: "waiting", lying: "still", running: "working", check: "checking" };
  const states: [RequestState, number][] = [
    ["waiting", 0], ["stuck", 0], ["working", 0], ["checking", 0], ["next", 0], ["next", 2 * DAY], ["received", 2 * DAY],
    ["paused", 0], ["paused", 2 * DAY], ["later", 0], ["kept", 0], ["done", 0], ["cancelled", 0],
  ];

  test.each(states)("request %s, still for %i ms", (state, idle) => {
    const r = row(state, idle);
    const bar = BAR[sectionOf(r, NOW)];
    const { sentence } = rowFacts(r, NOW, false);
    // Parts under "More" have no colour in the bar: neutral, and green for what is done.
    expect(sentence.tone).toBe(bar ? SENTENCE[bar][0] : state === "done" ? "success" : "neutral");
    expect(sentence.motion).toBe(state === "working" ? "work" : state === "waiting" ? "nudge" : undefined);
  });

  test("the four parts of the bar and each state differ in colour and shape", () => {
    expect((["waiting", "still", "working", "checking"] as const).map((k) => SENTENCE[k][0])).toEqual(["warning", "danger", "info", "success"]);
    // "kept" is one of the put-off states and looks like "later".
    const kinds = Object.entries(SENTENCE).filter(([k]) => k !== "kept");
    expect(new Set(kinds.map(([, look]) => look[1])).size).toBe(kinds.length);
  });

  test.each([...TASK_SECTIONS])("task %s wears its chip's tone and icon, also when it is his to check", (section) => {
    const state = ({ stuck: "blocked", check: "review", doing: "doing", next: "next", done: "done" } as const)[section];
    const [tone, Icon] = LOOK[section];
    expect(tone).toBe(({ stuck: "danger", check: "success", doing: "info", next: "neutral", done: "success" } as const)[section]);
    for (const his of [false, true]) {
      const html = renderToStaticMarkup(createElement(TaskRow, { item: { step: { id: "T-1", text: "item", state } }, now: NOW, his }));
      expect(/<span aria-hidden="true"[^>]*state-badge[^>]*>/.exec(html)![0]).toContain(`bg-tone-${tone}-bg`);
      expect(html).toContain(renderToStaticMarkup(createElement(Icon, { className: "size-3.5" })));
    }
  });
});

test("a row has no stripe, one icon for its state and progress in its tone", () => {
  const html = renderToStaticMarkup(createElement(SmartRow, { name: "item", sentence: { text: "Working", tone: "info", Icon: Hammer }, progress: { done: 1, total: 2, text: "1 of 2" } }));
  expect(html).not.toContain("w-0.5");
  expect(html.match(/<svg/g)).toHaveLength(1);
  expect(html).not.toContain("bg-primary");
  expect(html).toContain("bg-tone-info");
});
