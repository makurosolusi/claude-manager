import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { OutsideSession } from "../src/managers/outside.sessions.ts";
import type { Overlay } from "../src/policy/policy.overlays.ts";
import type { PolicyRow } from "../src/server/policy.types.ts";
import { Composer, TEMPLATES } from "../src/web/components/manager.chat.composer.tsx";
import { EXAMPLE_PROMPTS } from "../src/web/components/manager.chat.empty.tsx";
import { showLoadEarlier } from "../src/web/components/manager.chat.list.tsx";
import { DecisionsList, managerDecisionsQuery } from "../src/web/components/manager.decisions.panel.tsx";
import { RulesView } from "../src/web/components/manager.rules.panel.tsx";
import { emptyView, mergeSnapshot } from "../src/web/components/manager.session.model.tsx";
import { FORGET_BODY } from "../src/web/components/manager.session.menu.tsx";
import { RenamedNotice } from "../src/web/components/manager.session.rename.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { WorkerRow } from "../src/web/components/manager.session.worker.row.tsx";
import { ManagerSessionView } from "../src/web/components/manager.session.view.tsx";
import { OtherSessions } from "../src/web/components/managers.others.tsx";
import { plainSessions } from "../src/web/components/live.outside.tsx";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import type { AuthorityResponse } from "../src/web/lib/authority.client.ts";
import { grantScope, overlaysOf, workerRules } from "../src/web/lib/manager.rules.ts";

// test-only fixtures
const ID = "11111111-1111-4111-8111-111111111111";
const noop = () => {};
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/Users/me/acme/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...over,
});
const actions = { send: noop, dismissPending: noop, interrupt: noop, stop: noop, pin: noop, rename: noop, forget: noop, recover: noop, continueFrom: noop, loadEarlier: noop, checkpoint: noop, mode: noop };
const header = (m: Partial<ManagerRecord> = {}, over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(SessionHeader, { manager: rec(m), costUsd: 0.5, running: false, readOnly: false, busy: null, onInterrupt: noop, onStop: noop, onResume: noop, onPin: noop, onRename: noop, onForget: noop, onMode: noop, ...over }));
const session = (m: Partial<ManagerRecord>, earlierBefore: number | null | undefined = undefined) =>
  renderToStaticMarkup(createElement(ManagerSessionView, {
    manager: rec(m), view: emptyView(), health: [], approvals: [], requests: [], deviceNames: {}, readOnly: false, reconnecting: false, pending: [],
    earlier: { items: [], before: earlierBefore, loading: false, error: null }, busy: null, error: null, actions,
  }));

describe("new manager with no transcript", () => {
  test("an empty chat shows the empty state and example prompts, and no dead Load earlier", () => {
    const html = session({ transcriptPath: null });
    expect(html).toContain("No messages yet. Tell the manager what you want done; it plans the work and sends it to workers.");
    for (const p of EXAMPLE_PROMPTS) expect(html).toContain(p);
    expect(html).not.toContain("Load earlier");
  });

  test("Load earlier needs a transcript and a page left to read", () => {
    expect(showLoadEarlier(false, undefined)).toBe(false);
    expect(showLoadEarlier(true, undefined)).toBe(true);
    expect(showLoadEarlier(true, 40)).toBe(true);
    expect(showLoadEarlier(true, null)).toBe(false);
    expect(session({ transcriptPath: "/t.jsonl" })).toContain("Load earlier");
  });

  test("a chat with messages has no empty state", () => {
    const view = mergeSnapshot(emptyView(), [{ type: "user", uuid: "u1", text: "hi" }]);
    const html = renderToStaticMarkup(createElement(ManagerSessionView, {
      manager: rec(), view, health: [], approvals: [], requests: [], deviceNames: {}, readOnly: false, reconnecting: false, pending: [],
      earlier: { items: [], before: null, loading: false, error: null }, busy: null, error: null, actions,
    }));
    expect(html).not.toContain("No messages yet");
  });

  test("suggestion chips say what they insert", () => {
    expect(TEMPLATES.map((t) => t.label)).toEqual(["Delegate a task", "Ask for a status update", "Wrap up and report"]);
    const html = renderToStaticMarkup(createElement(Composer, { onSend: noop, sending: false }));
    for (const t of TEMPLATES) expect(html).toContain(`title="${t.tip.replaceAll('"', "&quot;")}"`);
  });
});

describe("session header", () => {
  test("a working manager has Stop in view; Resume only when it is not running", () => {
    expect(header({ status: "working" })).toMatch(/>\s*Stop<\/button>/);
    expect(header({ status: "working" })).not.toContain("Resume");
    for (const status of ["suspended", "exited"] as const) {
      const html = header({ status });
      expect(html).toContain("Resume");
      expect(html).not.toMatch(/>\s*Stop<\/button>/);
    }
  });

  test("header tap targets are 44px on phones; the Stop confirm is closed until clicked", () => {
    const html = header({ status: "working" });
    expect(html).toMatch(/<button[^>]*(?:aria-label="Rename manager"[^>]*max-sm:size-11|max-sm:size-11[^>]*aria-label="Rename manager")/);
    expect(html).toMatch(/<a href="[^"]*agents"[^>]*inline-flex[^>]*max-sm:min-h-11/);
    expect(html).toMatch(/<dialog(?![^>]*open)[^>]*>(?:(?!<\/dialog>).)*Stop this manager\?/);
  });

  test("the badge uses the shared status vocabulary", () => {
    expect(header({ status: "needs_you" })).toContain("Needs you");
    expect(header({ status: "waiting" })).toContain("Idle");
    expect(header({ status: "exited", exit: { reason: "crash", at: "2026-11-28T10:00:00Z" } as never })).toContain("Crashed");
    expect(managerStatus(rec({ status: "waiting" }), Date.now()).label).toBe("Idle");
  });

  test("More actions holds Rename, Make default, Switch mode and Forget, which confirms with its copy", () => {
    const html = header();
    for (const t of ["Rename", "Make default", "Switch to terminal", "Forget", "More actions"]) expect(html).toContain(t);
    expect(html).toContain("Forget this manager?");
    expect(html).toContain(FORGET_BODY);
    expect(html).toContain("Forget manager");
    expect(html).not.toContain("Checkpoint now");
  });

  test("a pinned manager shows the Default badge instead of the menu item; no pin icons", () => {
    const html = header({ pinned: true });
    expect(html).toContain("Default for this project");
    expect(html).not.toContain("Make default");
    expect(html).not.toContain("Unpin manager");
    expect(html).not.toContain("Pin manager");
  });

  test("it names the mode with a tooltip and the role with a link to Agents; no Role default chip or budget strip", () => {
    const html = header({}, { smart: { budget: { level: "ok" }, onModel: noop } });
    expect(html).toContain("Runs in: Chat");
    expect(html).toContain("Chat: you talk to it on this page.");
    expect(html).toContain("Role: manager (preset)");
    expect(html).toContain('href="#/agents"');
    expect(html).not.toContain("budget");
  });

  test("it shows the owner's name and a read-only dashboard gets no buttons", () => {
    expect(header({ name: "Release lead" })).toContain("Release lead");
    expect(header({ name: "Release lead" })).toContain('aria-label="Rename manager"');
    const ro = header({ name: "Release lead" }, { readOnly: true });
    expect(ro).toContain("Release lead");
    expect(ro).not.toContain("<button");
  });
});

describe("rename undo", () => {
  const findButton = (n: ReactNode): ReactElement<{ onClick?: () => void }> | null => {
    if (!n || typeof n !== "object") return null;
    if (Array.isArray(n)) return n.map(findButton).find(Boolean) ?? null;
    const el = n as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
    return el.type === "button" ? el : findButton(el.props?.children);
  };

  test("the notice names the new name and Undo restores the previous one exactly", () => {
    const calls: string[] = [];
    const el = RenamedNotice({ was: "Old name", now: "New name", onUndo: () => calls.push("Old name"), onClose: noop });
    const html = renderToStaticMarkup(el);
    expect(html).toContain("Renamed to &quot;New name&quot;");
    expect(html).toContain("Undo");
    findButton((el.props as { children: ReactNode }).children)?.props.onClick?.();
    expect(calls).toEqual(["Old name"]);
    expect(renderToStaticMarkup(RenamedNotice({ was: "Old name", now: null, onUndo: noop, onClose: noop }))).toContain("Name removed.");
  });
});

describe("Rules tab", () => {
  const cell = (decision: "allow" | "ask" | "deny") => ({ decision, source: "preset" as const });
  const row = (name: string): PolicyRow => ({
    row: name, kind: "preset",
    cells: { read: cell("allow"), edit: cell("allow"), test: cell("allow"), shell: cell("ask"), web: cell("allow"), agents: cell("ask"), git: cell("ask"), push: cell("deny"), mcp: cell("ask"), secrets: cell("deny"), control: cell("deny"), delete: cell("deny") },
  });
  const overlay = (o: Partial<Overlay> & { managerId?: string }): Overlay => ({ id: "o1", row: "coder", cap: "git", until: new Date(Date.now() + 30 * 60_000).toISOString(), by: "owner", ...o });
  const authority = (over: Partial<AuthorityResponse> = {}): AuthorityResponse => ({
    delegation: { caps: ["edit", "test", "git"], maxTtlMin: 90 }, policyEnabled: true, overlays: [], today: { granted: 0, used: 0 }, etag: "e", ...over,
  });
  const view = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(RulesView, { manager: { id: ID, agent: "manager" }, ...over } as never));

  test("worker rules group each role's capabilities as Allowed, Ask the manager and Blocked", () => {
    const g = workerRules([row("coder"), { ...row("main"), kind: "main" }, { ...row("unknown"), kind: "unknown" }]);
    expect(g.map((r) => r.role)).toEqual(["coder"]);
    expect(g[0]!.groups.map((x) => x.verdict)).toEqual(["allowed", "ask", "blocked"]);
    const html = view({ policy: { rows: [row("coder")] } });
    expect(html).toContain("Allowed:");
    expect(html).toContain("Ask the manager:");
    expect(html).toContain("Blocked:");
    expect(html).toContain("Run shell commands");
  });

  test("it shows the role, the grant scope and limit, the owner-only list, links and the own-work meter", () => {
    const html = view({ policy: { rows: [] }, authority: authority(), work: { edit: 12, shell: 3, read: 4, dispatch: 1, other: 0 } });
    expect(html).toContain("manager (preset)");
    expect(html).toContain("Edit files, Run tests, Use git (local)");
    expect(html).toContain("up to 90 min per grant");
    expect(html).toContain("Reports to you. Only you can: push, recursive delete. Publish, deploy and release need your decision on timing.");
    expect(html).toContain("Change on the Policy page");
    expect(html).toContain("Change what managers may grant");
    expect(html).toContain("Own work: 12 edits");
  });

  test("the owner-only list follows the manager's own row", () => {
    const withCells = (name: string, push: "allow" | "ask", del: "allow" | "ask"): PolicyRow => ({ ...row(name), cells: { ...row(name).cells, push: cell(push), delete: cell(del) } });
    const rows = [withCells("main", "ask", "ask"), withCells("manager", "allow", "ask"), withCells("architect", "allow", "allow"), withCells("unknown", "allow", "allow")];
    const shown = (agent: string, config: unknown = null) => view({ manager: { id: ID, agent }, policy: { rows, config } });
    expect(shown("manager")).toContain("Only you can: recursive delete. Publish");
    expect(shown("architect")).toContain("Reports to you. Publish, deploy and release need your decision on timing.");
    // No row of its own, a reserved name, or mainUsesAgentRow off: the main row.
    for (const html of [shown("other"), shown("unknown"), shown("manager", { mainUsesAgentRow: false })]) expect(html).toContain("Only you can: push, recursive delete.");
    expect(view()).toContain("Only you can: push, recursive delete."); // policy not loaded: nothing is allowed
  });

  test("the own-work meter is hidden when everything is zero", () => {
    expect(view({ work: { edit: 0, shell: 0, read: 0, dispatch: 0, other: 0 } })).not.toContain("Own work");
  });

  test("a per-manager entry narrows what it may grant", () => {
    expect(grantScope({ caps: ["edit", "git"], managers: { [ID]: ["git", "push"] } }, ID)).toEqual(["git"]);
    expect(grantScope({ caps: ["edit", "git"] }, ID)).toEqual(["edit", "git"]);
  });

  test("only the overlays this manager gave are listed", () => {
    const mine = overlay({ id: "a", by: `manager:${ID}`, reason: "run the build" });
    const short = overlay({ id: "b", by: `manager:${ID.slice(0, 8)}` });
    const tagged = overlay({ id: "c", managerId: ID });
    const other = overlay({ id: "d", by: "manager:99999999-9999" });
    const owner = overlay({ id: "e" });
    expect(overlaysOf([mine, short, tagged, other, owner], ID).map((o) => o.id)).toEqual(["a", "b", "c"]);
    const html = view({ authority: authority({ overlays: [mine, other] }) });
    expect(html).toContain("run the build");
    expect(html).not.toContain("99999999");
    expect(view({ authority: authority() })).toContain("None right now.");
  });
});

describe("Decisions tab", () => {
  const dec = (id: string) => ({ id, at: new Date().toISOString(), project: "/p", managerId: ID, worker: "coder", summary: "Allow git commit", decision: "granted" as const, reason: "Needed to finish the fix", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" as const } });

  test("the request is filtered to this manager and limited to 20", () => {
    expect(managerDecisionsQuery(ID)).toEqual({ manager: ID, limit: 20 });
  });

  test("a row has the badge, the reason and the worker; a link goes to the Policy page", () => {
    const html = renderToStaticMarkup(createElement(DecisionsList, { items: [dec("d1")] }));
    expect(html).toContain("Granted");
    expect(html).toContain("Needed to finish the fix");
    expect(html).toContain("Allow git commit");
    expect(html).toContain("See all on the Policy page");
  });

  test("with none it says so", () => {
    const html = renderToStaticMarkup(createElement(DecisionsList, { items: [] }));
    expect(html).toContain("No decisions by this manager yet.");
  });
});

describe("workers and Live sessions", () => {
  const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t1", agentId: null, type: "wkr-ui", description: "d", status: "running", by: null, startedAt: new Date().toISOString(), lastTool: null, unsafe: false, transcriptPath: null, ...over });
  const li = (w: WorkerView) => renderToStaticMarkup(createElement("ul", null, createElement(WorkerRow, { worker: w, readOnly: false, busy: false, onAct: noop })));
  const outside = (over: Partial<OutsideSession> & { stalledWorkers?: number } = {}) => ({
    sessionId: "s1", title: "Fix build", cwd: "/Users/me/acme/web", source: "live", alive: true, status: "unknown", agentId: null, lastTs: new Date().toISOString(),
    continueOptions: ["fork"], mainAgent: null, kind: "session", workers: 0, ...over,
  }) as OutsideSession & { stalledWorkers?: number };
  const others = (rows: (OutsideSession & { stalledWorkers?: number })[], canWrite = true) =>
    renderToStaticMarkup(createElement(OtherSessions, { others: rows, canWrite, busyId: null, fail: null, onContinue: noop }));

  test("a running worker has a badge; an ended one is plain text with none", () => {
    expect(li(worker())).toContain("h-5");
    const ended = li(worker({ status: "completed", stalled: true, idleMin: 90 }));
    expect(ended).toContain("completed");
    expect(ended).not.toContain("Stalled");
    expect(ended).not.toContain("h-5");
  });

  test("rows offer Continue in dashboard or Copy to a new manager, each with visible help", () => {
    const html = others([outside({ sessionId: "a", alive: false, continueOptions: ["resume", "fork"] }), outside({ sessionId: "b" })]);
    expect(html).toContain("Continue in dashboard");
    expect(html).toContain("Moves this session to the host so you can chat from any device. Close it in the terminal first.");
    expect(html).toContain("Copy to a new manager");
    expect(html).toContain("It&#x27;s still open in a terminal, so we start a new manager with a copy of its conversation. The terminal one keeps running.");
    expect(html).not.toContain("Fork here");
    expect(html).not.toContain("Continue here");
  });

  test("read-only dashboards get neither button nor help; stalled workers read N workers stalled", () => {
    expect(others([outside()], false)).not.toContain("<button");
    expect(others([outside()], false)).not.toContain("Copy to a new manager");
    const html = others([outside({ stalledWorkers: 2 })]);
    expect(html).toContain("2 workers stalled");
    expect(html).not.toContain("Its manager was told");
  });

  test("only plain sessions are listed", () => {
    expect(plainSessions([outside({ sessionId: "a" }), outside({ sessionId: "m", kind: "manager" })]).map((o) => o.sessionId)).toEqual(["a"]);
  });
});
