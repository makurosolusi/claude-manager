import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { HealthItem } from "../src/server/managers.types.ts";
import { canUpdateClaude, MESSAGE } from "../src/web/components/manager.session.health.tsx";
import { runStep, type SessionActions } from "../src/web/components/manager.session.actions.tsx";
import { emptyView, mergeSnapshot, olderThanLive, reduceView, resolveApproval, systemRows } from "../src/web/components/manager.session.model.tsx";
import { ManagerSessionView, type SessionViewProps } from "../src/web/components/manager.session.view.tsx";

// test-only fixtures
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "11111111-1111-4111-8111-111111111111", cwd: "/Users/me/acme/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true,
  status: "waiting", transcriptPath: null, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...over,
});
const turnEnd = (uuid: string, costUsd: number, durationMs = 41_000) => ({ type: "turn_end", subtype: "success", isError: false, costUsd, durationMs, terminalReason: null, userMessageUuid: uuid });
const EVENTS = [
  { type: "user", uuid: "u1", text: "run git status" },
  { type: "message", msgId: "m1", text: "", toolUses: [{ id: "t1", name: "Bash", input: { command: "git status" } }] },
  { type: "tool_result", toolUseId: "t1", isError: false, preview: "On branch main" },
  { type: "message", msgId: "m2", text: "Clean. Try `git log`:\n```sh\ngit log --oneline\n```", toolUses: [] },
  turnEnd("u1", 0.08),
];
const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "a1", managerId: rec().id, requestId: "p1", tool: "Bash", kind: "tool", input: { command: "rm -rf dist" },
  createdAt: "2026-11-28T10:01:00Z", expiresAt: null, status: "pending", ...over,
});
const HEALTH: HealthItem[] = [
  { code: "crashed", severity: "warn", message: "The manager process crashed.", primaryAction: { label: "Resume", verb: "recover", args: { how: "resume" } } },
  { code: "policy-missing", severity: "warn", message: "No policy is installed.", primaryAction: { label: "Enable policy", verb: "policy.enable", args: {} }, link: { href: "#/policy" } },
  { code: "claude-outdated", severity: "error", message: "Claude Code is old.", primaryAction: { label: "Update Claude Code", verb: "claude.update", args: {} }, link: { cli: "claude update" } },
];
const noop = () => {};
const actions: SessionActions = { send: noop, dismissPending: noop, interrupt: noop, stop: noop, pin: noop, rename: noop, forget: noop, recover: noop, continueFrom: noop, loadEarlier: noop, checkpoint: noop, mode: noop };
const props = (over: Partial<SessionViewProps> = {}): SessionViewProps => ({
  manager: rec(), view: mergeSnapshot(emptyView(), EVENTS), health: [], approvals: [], requests: [], deviceNames: {}, readOnly: false,
  reconnecting: false, pending: [], earlier: { items: [], before: undefined, loading: false, error: null }, busy: null, error: null, actions, ...over,
});
const render = (over: Partial<SessionViewProps> = {}) => renderToStaticMarkup(createElement(ManagerSessionView, props(over)));

describe("session view model", () => {
  test("a turn end adds one footer after the last message; a replayed one adds none", () => {
    const v = mergeSnapshot(emptyView(), EVENTS);
    expect(v.footers).toEqual([{ afterId: "m2", costUsd: 0.08, durationMs: 41_000, isError: false }]);
    expect(mergeSnapshot(v, EVENTS)).toBe(v);
  });

  test("the footer cost is the turn's share of the growing process total", () => {
    let v = mergeSnapshot(emptyView(), EVENTS);
    v = reduceView(v, { type: "user", uuid: "u2", text: "again" } as never);
    v = reduceView(v, turnEnd("u2", 0.11, 2000) as never);
    expect(v.footers[1]).toMatchObject({ afterId: "u2", durationMs: 2000 });
    expect(v.footers[1]!.costUsd).toBeCloseTo(0.03);
  });

  test("a view opened mid-chat shows the turn's own cost, not the process total", () => {
    const end = { ...turnEnd("u1", 1949.18, 3000), isError: true, models: [{ model: "gpt-5", costUsd: 0 }] };
    const v = mergeSnapshot(emptyView(), [...EVENTS.slice(0, -1), end]);
    expect(v.footers[0]!.costUsd).toBe(0);
    expect(v.chat.costUsd).toBe(1949.18);
    const next = reduceView(reduceView(v, { type: "user", uuid: "u2", text: "again" } as never), { ...turnEnd("u2", 1950.02), models: [{ model: "gpt-5", costUsd: 0.5 }, { model: "haiku", costUsd: 0.34 }] } as never);
    expect(next.footers[1]!.costUsd).toBeCloseTo(0.84);
  });

  test("worker events group per parent call; a snapshot replaces the group instead of doubling it", () => {
    const w = (kind: string) => ({ type: "worker", parentToolUseId: "t9", kind });
    let v = mergeSnapshot(emptyView(), [w("assistant"), w("user")]);
    expect(v.workers).toEqual([{ parentToolUseId: "t9", count: 2, kinds: { assistant: 1, user: 1 } }]);
    v = mergeSnapshot(v, [w("assistant"), w("user")]);
    expect(v.workers[0]!.count).toBe(2);
  });

  test("transcript items stop where the live chat begins", () => {
    const chat = mergeSnapshot(emptyView(), EVENTS).chat;
    const items = [{ id: "old", role: "user" as const, ts: null, text: "x", tools: [] }, { id: "u1", role: "user" as const, ts: null, text: "dup", tools: [] }];
    expect(olderThanLive(items, chat).map((m) => m.id)).toEqual(["old"]);
  });

  test("an owner action runs its call even with no follow-up", async () => {
    let calls = 0;
    await runStep(async () => { calls++; });
    let got: unknown = null;
    await runStep(async () => "rec", (r) => { got = r; });
    expect(calls).toBe(1);
    expect(got).toBe("rec");
  });

  test("resolved frames mark the approval; restarts become system rows", () => {
    expect(resolveApproval([approval()], { approvalId: "a1", decision: "allow", by: "dev1" }, "t")[0]).toMatchObject({ status: "allowed", by: "dev1", answeredAt: "t" });
    const now = Date.parse("2026-12-17T10:00:00Z");
    const cut = { code: null, signal: null, at: "2026-12-17T09:50:00Z", reason: "host-restart" as const };
    expect(systemRows(rec({ restarts: [], exit: cut }), undefined, [], now).map((r) => r.text)).toEqual(["Host restarted while this manager was working"]);
  });

  test("restart markers: a crash keeps the crash label, a host resume gets the planned one, consecutive ones merge", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const a = "2026-12-17T09:00:00Z";
    const b = "2026-12-17T09:30:00Z";
    const text = (m: Parameters<typeof systemRows>[0], crashMax?: number, seen: string[] = []) => systemRows(m, crashMax, seen, now).map((r) => r.text);
    expect(text({ restarts: [a], exit: null })).toEqual(["Restarted after crash · 1"]);
    expect(text({ restarts: [a], hostResumes: [a], exit: null })).toEqual(["Restarted with the host"]);
    expect(text({ restarts: [a, b], exit: null }, 3)).toEqual(["Restarted after crash · 2/3"]); // merged: one row, not two
    expect(text({ restarts: [a, b], hostResumes: [a, b], exit: null })).toEqual(["Restarted with the host · 2×"]);
    expect(text({ restarts: [a, b], hostResumes: [a], exit: null })).toEqual(["Restarted 2×"]);
    expect(text({ restarts: [a], hostResumes: [a], exit: null }, undefined, ["host-restart"])).toEqual([]); // the chat's own event wins
  });

  test("restart markers older than the shown window are gone", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const old = "2026-12-16T05:01:47Z"; // yesterday's two stayed in the chat for good
    expect(systemRows(rec({ restarts: [old, old.replace("47", "48")], exit: null }), undefined, [], now)).toEqual([]);
  });
});

describe("session view render", () => {
  test("user, assistant and tool rows, the code block and the turn footer", () => {
    const html = render();
    expect(html).toContain("run git status");
    expect(html).toContain("git status");
    expect(html).toContain("<code");
    expect(html).toContain("git log --oneline");
    expect(html).toContain("$0.08 · 41 s");
    expect(html).toContain("acme/web");
    expect(html).toContain("Message the manager");
    expect(html).not.toContain(">Interrupt<");
  });

  test("a pending approval is pinned above the composer; an answered one collapses inline", () => {
    const html = render({ approvals: [approval(), approval({ id: "a2", status: "allowed", by: "loopback", answeredAt: "2026-11-28T10:02:00Z" })] });
    const pinned = html.slice(html.indexOf('aria-label="Waiting for you"'));
    expect(pinned).toContain("rm -rf dist");
    expect(pinned).toContain("Delete the folder dist");
    expect(pinned).toContain('aria-label="Delete"'); // the button names the action (C18)
    expect(html.indexOf("Allowed from this computer")).toBeLessThan(html.indexOf('aria-label="Waiting for you"'));
  });

  test("Interrupt shows while a turn runs, and sending… until the echo", () => {
    const view = reduceView(mergeSnapshot(emptyView(), EVENTS), { type: "user", uuid: "u2", text: "next" } as never);
    const html = render({ view, pending: [{ key: "k", text: "later", uuid: "u3" }] });
    expect(html).toContain("Interrupt");
    expect(html).toContain("sending…");
    expect(render({ view, pending: [{ key: "k", text: "next", uuid: "u2" }] })).not.toContain("sending…");
  });

  test("health actions: a host button, a link, and Update Claude Code as a button (a CLI hint when read-only)", () => {
    const html = render({ health: HEALTH });
    expect(html).toContain(">Resume</button>");
    expect(html).toContain('href="#/policy"');
    expect(html).toContain(">Update Claude Code</button>");
    expect(html).not.toContain("claude update</code>");
    const ro = render({ health: HEALTH, readOnly: true });
    expect(ro).not.toContain(">Update Claude Code</button>");
    expect(ro).toContain("claude update</code>");
  });

  test("the Update button needs a writable page on this computer (never a paired phone)", () => {
    expect(canUpdateClaude(false, "127.0.0.1")).toBe(true);
    expect(canUpdateClaude(false, "localhost")).toBe(true);
    expect(canUpdateClaude(true, "127.0.0.1")).toBe(false);
    expect(canUpdateClaude(false, "192.168.1.20")).toBe(false);
  });

  test("a health message keeps a readable basis and wraps long tokens (no one-character column)", () => {
    const html = render({ health: [{ ...HEALTH[0]!, message: "Crashed: ClaudeCode".repeat(20) }] });
    expect(html).toContain(`class="${MESSAGE}"`);
    expect(MESSAGE).toContain("flex-[1_1_12rem]");
    expect(MESSAGE).toContain("[overflow-wrap:anywhere]");
    expect(MESSAGE).not.toMatch(/(^| )flex-1( |$)/);
  });

  test("a checkpoint warning's button is live, with no leftover release note", () => {
    const failing: HealthItem = { code: "brain-failing", severity: "warn", message: "Brain checkpoints are failing.", primaryAction: { label: "Retry", verb: "checkpoint", args: {} } };
    const html = render({ health: [failing] });
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>Retry<\/button>/);
    expect(html).not.toContain("coming in");
    expect(render({ health: [failing], busy: "checkpoint" })).toMatch(/<button[^>]*disabled=""[^>]*>Retry<\/button>/);
  });

  test("strips render inside the chat column, so the workers rail never moves (backlog d)", () => {
    const html = render({ health: HEALTH, error: "boom", note: "Queued", reconnecting: true });
    const row = html.indexOf('class="flex min-h-0 min-w-0 flex-col max-lg:order-first');
    expect(row).toBeGreaterThan(html.indexOf('role="tabpanel"'));
    for (const marker of ['aria-label="Health"', ">boom<", ">Queued<", "Reconnecting"]) expect(html.indexOf(marker)).toBeGreaterThan(row);
  });

  test("read-only: no composer and no owner buttons, a CLI hint instead", () => {
    const html = render({ readOnly: true, health: HEALTH, approvals: [approval()] });
    expect(html).not.toContain("Message the manager");
    expect(html).not.toContain(">Resume</button>");
    expect(html).not.toContain(">Allow<");
    expect(html).not.toContain('aria-label="Delete"');
    expect(html).toContain("claude-manager run");
  });
});
