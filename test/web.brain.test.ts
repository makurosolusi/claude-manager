import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BRAIN_SECTIONS, BRAIN_TITLES, emptySections, type BrainHistoryLine, type BrainItem, type BrainView } from "../src/brain/brain.types.ts";
import { NeedsHistory, historyRows } from "../src/web/components/needs.history.tsx";
import { BrainPanel, BrainSummary } from "../src/web/components/manager.session.brain.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { checkpointNote } from "../src/web/components/manager.session.actions.tsx";
import { BrainBody, type BrainActions } from "../src/web/pages/brain.page.tsx";
import type { BrainApi } from "../src/web/lib/brain.client.ts";
import { applyEdit, brainSummary, canUndo, costLine, historyText, isEmptyBrain, saveEdit, sectionRows } from "../src/web/lib/brain.model.ts";
import { classifyLoad } from "../src/web/lib/brain.use.ts";
import { runHealthAction } from "../src/web/lib/health.action.ts";
import { applyEvent, emptyChat } from "../src/web/lib/managers.model.ts";

// test-only fixtures
const NOW = Date.parse("2026-11-28T12:00:00Z");
const item = (id: string, text: string, over: Partial<BrainItem> = {}): BrainItem => ({ id, text, src: "owner", at: "2026-11-28T11:57:00Z", ...over });
const view = (over: Partial<BrainView> = {}): BrainView => {
  const sections = emptySections();
  sections.goal = [item("b1", "Ship <b>v0.6.1</b>", { pinned: true })];
  sections.tasks = [item("b2", "Write the brain page", { src: "model" })];
  sections.decisions = ["d1", "d2", "d3", "d4", "d5", "d6", "d7"].map((id, i) => item(`b${10 + i}`, `${id} decision`, { src: "update" }));
  return { key: "acme-web", cwd: "/Users/me/acme/web", seq: 20, sections, etag: "e1", updatedAt: "2026-11-28T11:57:00Z", meta: { version: 1, offsets: {}, costWeek: { weekStart: "2026-11-23", usd: 0.12 } }, ...over };
};
const empty = (): BrainView => view({ sections: emptySections(), updatedAt: null });
const noop = () => {};
const actions: BrainActions = { edit: async () => null, pin: noop, undo: noop, retry: noop, reload: noop };
const HISTORY: BrainHistoryLine[] = [
  { ts: "2026-11-28T11:58:00Z", source: "checkpoint", ops: [{ op: "remove", id: "b2" }, { op: "remove", id: "b3" }], inverse: [{ op: "pin", id: "b1", pinned: false }] },
  { ts: "2026-11-28T11:50:00Z", source: "brain-update", ops: [{ op: "add", section: "goal", text: "x" }], inverse: [{ op: "remove", id: "b1" }] },
];
const body = (over: Partial<Parameters<typeof BrainBody>[0]> = {}) =>
  renderToStaticMarkup(createElement(BrainBody, { view: view(), history: HISTORY, readOnly: false, stale: false, error: null, busy: null, actions, ...over }));

describe("brain model", () => {
  test("sections come in file order with their titles and caps; items keep file order", () => {
    const rows = sectionRows(view().sections);
    expect(rows.map((r) => r.id)).toEqual([...BRAIN_SECTIONS]);
    expect(rows.map((r) => r.title)).toEqual(BRAIN_SECTIONS.map((s) => BRAIN_TITLES[s]));
    expect(rows.find((r) => r.id === "tasks")!.cap).toBe(30);
    expect(isEmptyBrain(empty().sections)).toBe(true);
    expect(isEmptyBrain(view().sections)).toBe(false);
  });

  test("edits apply as owner without mutating the loaded view; new items take b<seq+1>", () => {
    const v = view();
    const added = applyEdit(v, { kind: "add", section: "risks", text: "Disk full" }, "t1");
    expect(added.risks).toEqual([{ id: "b21", text: "Disk full", src: "owner", at: "t1" }]);
    expect(v.sections.risks).toEqual([]);
    const updated = applyEdit(v, { kind: "update", section: "tasks", id: "b2", text: "Done it" }, "t2");
    expect(updated.tasks[0]).toMatchObject({ id: "b2", text: "Done it", src: "owner", at: "t2" });
    expect(v.sections.tasks[0]!.text).toBe("Write the brain page");
    expect(applyEdit(v, { kind: "remove", section: "tasks", id: "b2" }, "t3").tasks).toEqual([]);
  });

  test("the cost line and the rail summary", () => {
    expect(costLine(view(), NOW)).toBe("This week: $0.12 · last update 3m ago");
    expect(costLine(empty(), NOW)).toBe("This week: $0.12 · no updates yet");
    const s = brainSummary(view().sections);
    expect(s.decisions.map((d) => d.text)).toEqual(["d7 decision", "d6 decision", "d5 decision", "d4 decision", "d3 decision"]);
  });

  test("history lines read as sentences; undo is offered once per undoable line", () => {
    expect(historyText(HISTORY[0]!)).toBe("Checkpoint · 2 changes");
    expect(historyText({ ts: "t", source: "checkpoint", ops: [], skipped: "no new messages" })).toBe("Checkpoint skipped: no new messages");
    expect(canUndo(HISTORY[0]!, HISTORY)).toBe(true);
    expect(canUndo({ ...HISTORY[0]!, inverse: undefined }, HISTORY)).toBe(false);
    const undone = [{ ts: "t3", source: "restore" as const, ops: [], undoes: HISTORY[1]!.ts }, ...HISTORY];
    expect(canUndo(HISTORY[1]!, undone)).toBe(false);
  });

  test("a failed load reads as no-brain, host-down or error", () => {
    expect(classifyLoad({ status: 404, message: "m" })).toEqual({ state: "none" });
    expect(classifyLoad({ status: 503, startHost: true, serverMessage: "down", stoppedByOwner: true, message: "m" })).toEqual({ state: "host-down", message: "down", stoppedByOwner: true });
    expect(classifyLoad(new Error("boom"))).toEqual({ state: "error", message: "boom" });
  });
});

describe("inline edit through the client", () => {
  const api = (put: BrainApi["put"]) => ({ put });

  test("Save sends the edited sections with the page's etag and answers the new view", async () => {
    const calls: unknown[][] = [];
    const next = view({ etag: "e2" });
    const r = await saveEdit(api(async (...a) => (calls.push(a), next)), view(), { kind: "update", section: "goal", id: "b1", text: "New goal" }, "t");
    expect(r).toEqual({ ok: true, view: next });
    expect(calls[0]![0]).toBe("acme-web");
    expect(calls[0]![2]).toBe("e1");
    expect((calls[0]![1] as ReturnType<typeof emptySections>).goal[0]).toMatchObject({ id: "b1", text: "New goal", src: "owner" });
  });

  test("a 412 is stale ('Changed elsewhere'); another failure keeps its message", async () => {
    const stale = await saveEdit(api(async () => { throw Object.assign(new Error("PUT failed (412)"), { status: 412 }); }), view(), { kind: "remove", section: "goal", id: "b1" });
    expect(stale).toEqual({ ok: false, stale: true, error: "Changed elsewhere" });
    const other = await saveEdit(api(async () => { throw new Error("network"); }), view(), { kind: "remove", section: "goal", id: "b1" });
    expect(other).toEqual({ ok: false, stale: false, error: "network" });
  });
});

describe("brain page", () => {
  test("sections render in order with pins, source badges and the cost line; brain text is escaped", () => {
    const html = body();
    const at = (["goal", "decisions", "tasks"] as const).map((s) => html.indexOf(`</svg>${BRAIN_TITLES[s]}</span></h2>`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // sections with notes first, the others as one line whose words add there
    expect(html.indexOf(">Empty:<")).toBeGreaterThan(at[2]!);
    expect(html).toContain('aria-label="Add to Risks"');
    expect(html).not.toContain(`</svg>${BRAIN_TITLES.risks}</span></h2>`);
    expect(html).not.toContain("/15<");
    expect(html).toContain("acme/web");
    expect(html).toContain("This week: $0.12");
    expect(html).toContain("Unpin item");
    expect(html).toContain("Pin item");
    expect(html).toContain(">Update<");
    expect(html).toContain(">Model<");
    expect(html).toContain("Ship &lt;b&gt;v0.6.1&lt;/b&gt;");
    expect(html).not.toContain("<b>v0.6.1</b>");
    expect(html).toContain("Undo");
    expect(html).toContain("Add item");
  });

  test("read-only mode shows no buttons: no pin, edit, add, remove, undo or retry", () => {
    const html = body({ readOnly: true, view: view({ meta: { ...view().meta, failure: { at: "t", cause: "boom" } } }) });
    expect(html).not.toContain("<button");
    expect(html).toContain("Last checkpoint failed: boom");
    expect(html).toContain('aria-label="Pinned"');
  });

  test("an empty brain explains itself and offers Add goal", () => {
    const html = body({ view: empty(), history: [] });
    expect(html).toContain("This brain is empty. It fills in as managers work");
    expect(html).toContain('aria-label="Add to Goal"');
    expect(html).toContain("No changes recorded yet.");
    const locked = body({ view: empty(), history: [], readOnly: true });
    expect(locked).toContain(">goal,<");
    expect(locked).not.toContain("<button");
  });

  test("a section shows its count only when nearly full", () => {
    const sections = emptySections();
    sections.risks = Array.from({ length: 12 }, (_, i) => item(`b${i + 1}`, "r"));
    sections.goal = [item("b99", "g")];
    const html = body({ view: view({ sections }) });
    expect(html).toContain(">12/15<");
    expect(html).not.toContain(">1/15<");
  });

  test("a brain with no folder is titled with the project's name, never the raw key", () => {
    expect(body({ view: view({ cwd: undefined }), name: "acme/web" })).toContain(">acme/web</h1>");
    expect(body({ view: view({ cwd: undefined }) })).toContain(">Project brain</h1>");
  });

  test("a failed checkpoint shows its cause with Retry; a stale save shows Changed elsewhere with Reload", () => {
    const failed = body({ view: view({ meta: { ...view().meta, failure: { at: "t", cause: "model timed out" } } }) });
    expect(failed).toContain("Last checkpoint failed: model timed out");
    expect(failed).toContain("Retry");
    const stale = body({ stale: true });
    expect(stale).toContain("Changed elsewhere");
    expect(stale).toContain("Reload");
  });
});

describe("session rail and header", () => {
  const panel = { brainKey: "acme-web", managerId: "m1", readOnly: false, refresh: 0, checkpointBusy: false, onCheckpoint: noop };

  test("the Brain tab links to the brain page for this manager and offers Checkpoint now (owner only)", () => {
    const owner = renderToStaticMarkup(createElement(BrainPanel, panel));
    expect(owner).toContain('href="#/managers/brain/acme-web?m=m1"');
    expect(owner).toContain("Open brain");
    expect(owner).toContain("Checkpoint now");
    expect(renderToStaticMarkup(createElement(BrainPanel, { ...panel, readOnly: true }))).not.toContain("Checkpoint now");
    expect(renderToStaticMarkup(createElement(BrainPanel, { ...panel, brainKey: undefined }))).toContain("No brain for this project yet");
  });

  test("the summary lists the goal, open tasks and the last five decisions as text", () => {
    const html = renderToStaticMarkup(createElement(BrainSummary, { sections: view().sections }));
    expect(html).toContain("Ship &lt;b&gt;v0.6.1&lt;/b&gt;");
    expect(html).toContain("Write the brain page");
    expect(html).toContain("d7 decision");
    expect(html).not.toContain("d2 decision");
  });

  const header = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(SessionHeader, {
      manager: { id: "m1", cwd: "/a/b", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null, createdAt: "t", lastEventAt: null, pid: 1, exit: null, restarts: [] },
      costUsd: 0, running: false, readOnly: false, busy: null, onInterrupt: noop, onStop: noop, onPin: noop, onResume: noop, onRename: noop, onForget: noop, onMode: noop, ...over,
    }));

  test("Checkpoint now lives on the Brain tab, not in the More actions menu", () => {
    expect(header()).not.toContain("Checkpoint now");
  });

  test("the context meter shows once contextPct exists", () => {
    expect(header()).not.toContain("% context");
    expect(header({ contextPct: 62.4 })).toContain("62% context");
  });

  test("the checkpoint note reads Queued or the reason; the health verb runs the handler", () => {
    expect(checkpointNote({ queued: true })).toBe("Queued");
    expect(checkpointNote({ queued: false, reason: "No new messages" })).toBe("No new messages");
    let ran = 0;
    const h = { recover: noop, continueFrom: noop, checkpoint: () => { ran++; } };
    expect(runHealthAction({ verb: "checkpoint", args: {} }, h)).toBe(true);
    expect(ran).toBe(1);
  });
});

describe("chat events", () => {
  test("turn_end keeps contextPct; one without it keeps the last known value", () => {
    const end = (extra: object) => ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0.1, durationMs: 1, terminalReason: null, userMessageUuid: null, ...extra }) as never;
    const first = applyEvent(emptyChat(), end({ contextPct: 62 }));
    expect(first.contextPct).toBe(62);
    expect(applyEvent(first, end({})).contextPct).toBe(62);
    expect(emptyChat().contextPct).toBeNull();
  });

  test("brain and compact system events become notice rows", () => {
    let s = applyEvent(emptyChat(), { type: "system", kind: "brain", text: "Brain updated · 3 changes" } as never);
    s = applyEvent(s, { type: "system", kind: "compact" } as never);
    expect(s.messages.map((m) => [m.system, m.text])).toEqual([["brain", "Brain updated · 3 changes"], ["compact", "Context compacted"]]);
  });
});

describe("needs-you history", () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const req = (over: object) => ({ id: "r1", status: "approved", answeredAt: "2026-11-28T11:00:00Z", changes: [{ row: "coder", capability: "shell", decision: "allow" }], ...over }) as never;

  test("an answered temporary request keeps its window on the row", () => {
    const rows = historyRows([], [req({ temporary: { until, from: { "coder.shell": "ask" } } })], {});
    expect(rows[0]!.temporary).toEqual({ until, from: { "coder.shell": "ask" } });
    expect(historyRows([], [req({})], {})[0]!.temporary).toBeUndefined();
  });

  test("History shows 'Allowed until … · Revoke now' for it", () => {
    const html = renderToStaticMarkup(createElement(NeedsHistory, { requests: [req({ temporary: { until, from: { "coder.shell": "ask" } } })], names: {} }));
    expect(html).toContain("Allowed until");
    expect(html).toContain("Revoke now");
  });
});
