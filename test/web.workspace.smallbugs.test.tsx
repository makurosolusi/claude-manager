import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { LearningView } from "../src/web/components/workspace.dock.learning.tsx";
import { jobsMeta } from "../src/web/components/workspace.dock.jobs.tsx";
import { nextUpMeta } from "../src/web/components/workspace.dock.next.tsx";
import { TeamCard } from "../src/web/components/workspace.dock.team.tsx";
import { TeamView } from "../src/web/components/workspace.team.tsx";
import { onFreeEscape } from "../src/web/lib/escape.ts";
import { viewStatus, viewStatusLabel } from "../src/web/lib/use.browser.canvas.ts";
import { lastRunOf } from "../src/web/lib/workspace.floats.use.ts";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import { WORK_TABS } from "../src/web/components/workspace.dock.work.tabs.ts";
import { WorkspaceBrowserAgent } from "../src/web/components/workspace.browser.agent.tsx";
import { PanelToast } from "../src/web/components/workspace.panel.ui.tsx";
import { enterRoot, onConflictSolved, publishSave } from "../src/web/lib/workspace.badges.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";
import type { LearningStats } from "../src/learn/learn.types.ts";

// T-1053: small bugs of the workspace page, one block per number (IMPROVE/11-bug.md).

const noop = () => {};

describe("X2 + X30: job runs", () => {
  const run = { id: "r1", jobId: "j1", n: 1, managerId: "m1", startedAt: "2026-12-19T09:00:00.000Z", status: "failed" } as JobRun;
  test("the last run comes with the job list, so there is no request per job", () => {
    expect(lastRunOf([{ id: "j1", lastRun: run } as JobView, { id: "j2" } as JobView])("j1")).toBe(run);
  });
  test("a failed read is said, never shown as healthy or as nothing to do", () => {
    expect(jobsMeta([], () => undefined, "14:20")).toBe("as of 14:20");
    expect(jobsMeta([], () => undefined, "")).toBe("not checked");
    expect(nextUpMeta(0, true)).toBe("Jobs not checked");
    expect(nextUpMeta(2, true)).toBe("2 need you");
  });
});

describe("X3/C14: a message that failed to send", () => {
  const thread = (p: { unconfirmed?: boolean }) => renderToStaticMarkup(createElement(ChatThread, {
    view: emptyView(), earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, running: false,
    pending: [{ key: "k", text: "hi", error: "host is down", ...p }], onDismissPending: noop, onRetryPending: noop, onEditPending: noop, crew: { speaker: CLAUDE_SPEAKER },
  }));
  test("offers Try again and Edit beside Dismiss", () => {
    const out = thread({});
    for (const word of [">Try again<", ">Edit<", ">Dismiss<"]) expect(out).toContain(word);
  });
  test("an unconfirmed one can only be tried again under its key (an edit could send it twice)", () => {
    const out = thread({ unconfirmed: true });
    expect(out).toContain(">Try again<");
    expect(out).not.toContain(">Edit<");
  });
});

describe("X5/E16: Esc in a text field other than the message box", () => {
  let off = noop;
  afterEach(() => off());
  const field = (tag: string, id = "") => ({ matches: (sel: string) => sel.includes(tag), id });
  let clock = 1e9; // each press long after the last one (the rule ignores a quick second Esc)
  const press = (target: unknown) => {
    const win = new EventTarget();
    let stopped = 0;
    off = onFreeEscape(() => { stopped++; }, win as never, () => false);
    const e = new Event("keydown", { cancelable: true });
    for (const [k, v] of Object.entries({ key: "Escape", timeStamp: (clock += 10_000), target })) Object.defineProperty(e, k, { value: v });
    win.dispatchEvent(e);
    return stopped;
  };
  // The rule remembers the last used Esc across listeners: leave it at time 0 for the other Esc tests of the same run.
  afterAll(() => {
    const win = new EventTarget();
    off = onFreeEscape(noop, win as never, () => true);
    const e = new Event("keydown", { cancelable: true });
    for (const [k, v] of Object.entries({ key: "Escape", timeStamp: 0 })) Object.defineProperty(e, k, { value: v });
    win.dispatchEvent(e);
    off();
  });
  test("never stops the work", () => {
    expect(press(field("input"))).toBe(0);
    expect(press(field("textarea"))).toBe(0);
  });
  test("the message box still does", () => {
    expect(press(field("textarea", "workspace-composer"))).toBe(1);
  });
});

describe("X12: a browser seen from outside whose picture cannot be had", () => {
  test("is not called Ended", () => {
    const ended = viewStatus({ connected: true, stream: "ended", lastAt: null, now: 0 });
    expect(viewStatusLabel(ended, "b-seen-3")).toBe("Runs outside this chat");
    expect(viewStatusLabel(ended, "b-3")).toBe("Ended");
  });
});

describe("X16: the search for agent browsers ends", () => {
  test("a failed read says so and offers Try again", () => {
    const wb = { ready: false, failed: "Couldn't look for agent browsers.", retry: noop, list: [], viewed: null } as never;
    const out = renderToStaticMarkup(createElement(WorkspaceBrowserAgent, { wb, chatId: null, visible: true, max: false, onMax: noop, canMax: false, onToast: noop }));
    expect(out).toContain("Couldn&#x27;t look for agent browsers.");
    expect(out).toContain("Try again");
  });
});

describe("X17 + X27: the changed-on-disk notice", () => {
  test("hears that the conflict was solved", () => {
    const solved: string[] = [];
    const off = onConflictSolved((p) => solved.push(p));
    enterRoot("x17");
    publishSave("x17", "a.ts", "conflict");
    publishSave("x17", "a.ts", "saved");
    off();
    expect(solved).toEqual(["a.ts"]);
  });
  test("leaves the narrow strip of a minimized terminal", () => {
    const at = (stack: boolean) => renderToStaticMarkup(createElement(PanelToast, { text: "a.ts changed on disk", tone: "warning", stack, onClose: noop }));
    expect(at(false)).toContain("absolute inset-x-3");
    expect(at(true)).not.toContain("absolute inset-x-3");
  });
});

describe("X19: one name for a helper", () => {
  const bots = botsOf({ roster: ["coder"] }, [], [], {});
  const team = { id: "default", name: "Default", implicit: true, manager: "manager", purpose: "", roster: ["coder"] } as never;
  const props = { team, bots, managerId: "m1", workers: [], readOnly: true };
  test("the Team card says the nickname, the list the nickname and the role", () => {
    expect(renderToStaticMarkup(createElement(TeamCard, props))).toContain("Cody is free.");
    expect(renderToStaticMarkup(createElement(TeamView, props))).toContain("Cody (coder)");
  });
});

describe("X25: the arrow follows the number", () => {
  const stats = { owner: { captured: 0, waiting: 0, repeats: 1, repeatsPrev: 2 }, lessons: { active: 0, recurRate: null }, workers: { acc: null, accPrev: null, n: 0 }, brain: { live: 0, archived: 0, merged14d: 0, injectedChars: null, budgetChars: null } } as unknown as LearningStats;
  test("fewer repeated mistakes: an arrow down, coloured as good", () => {
    const out = renderToStaticMarkup(createElement(LearningView, { stats }));
    expect(out).toContain('aria-label="down, better"');
    expect(out).toContain("lucide-arrow-down");
  });
});

describe("X28: the Work card's tabs", () => {
  test("have short names, so the third one is not cut", () => {
    expect(Math.max(...WORK_TABS.map((t) => t.label.length))).toBeLessThanOrEqual(5);
  });
});
