import { afterEach, describe, expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { Composer } from "../src/web/components/manager.chat.composer.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ManagerSessionView, type SessionViewProps } from "../src/web/components/manager.session.view.tsx";
import { LiveWorkers } from "../src/web/components/manager.session.worker.list.tsx";
import { WorkerRow } from "../src/web/components/manager.session.worker.row.tsx";
import { TeamPanel, viaManagerText } from "../src/web/components/manager.team.tsx";
import { byDay, managerDecisionsQuery, TIMELINE_MAX, timelineItems } from "../src/web/components/manager.timeline.items.ts";
import { TimelineList } from "../src/web/components/manager.timeline.tsx";
import { abilities, OFF_TEXT } from "../src/web/lib/abilities.text.ts";
import { MANAGER_TABS, nextTab, pageTabOf, shownTab, tabOf } from "../src/web/lib/manager.tabs.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// test-only fixtures
const ID = "11111111-1111-4111-8111-111111111111";
const noop = () => {};
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/Users/me/acme/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t1", agentId: "a1", type: "coder", description: "Fix login", status: "running", by: null, startedAt: "2026-11-28T10:00:00Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
let sent: string[] = [];
const props = (m: Partial<ManagerRecord> = {}, over: Partial<SessionViewProps> = {}): SessionViewProps => ({
  manager: rec(m), view: { ...emptyView(), workerViews: [worker()] }, health: [], approvals: [], requests: [], deviceNames: {}, readOnly: false, reconnecting: false, pending: [],
  earlier: { items: [], before: null, loading: false, error: null }, busy: null, error: null,
  actions: { send: (t) => void sent.push(t), dismissPending: noop, interrupt: noop, stop: noop, pin: noop, rename: noop, forget: noop, recover: noop, continueFrom: noop, loadEarlier: noop, checkpoint: noop, mode: noop },
  ...over,
});
const g = globalThis as { matchMedia?: unknown; location?: unknown };
const KEYS = ["matchMedia", "location"] as const;
const before = KEYS.map((k) => Object.getOwnPropertyDescriptor(g, k));
/** Puts both globals back; one that was absent is deleted, so `"location" in globalThis` stays true to the runtime. */
const restore = () => KEYS.forEach((k, i) => { if (before[i]) Object.defineProperty(g, k, before[i]); else delete g[k]; });
const at = (wide: boolean, tab?: string) => {
  g.matchMedia = () => ({ matches: wide, addEventListener: noop, removeEventListener: noop });
  g.location = { hash: `#/managers/${ID}${tab ? `?tab=${tab}` : ""}`, protocol: "http:", host: "127.0.0.1:1" };
};
const page = (p = props()) => renderToStaticMarkup(createElement(ManagerSessionView, p));
const count = (html: string, s: string) => html.split(s).length - 1;
const selected = (html: string) => /id="manager-tab-(\w+)"[^>]*aria-selected="true"/.exec(html)?.[1];
afterEach(() => { closeManagersSocket(); restore(); sent = []; });

describe("tabs and deep links", () => {
  test("the pre-3.0 names open the panel that replaced them; unknown or none is the default", () => {
    const open = (t: string) => pageTabOf(`#/managers/${ID}?tab=${t}`);
    expect(["workers", "rules", "decisions", "brain"].map(open)).toEqual(["team", "abilities", "timeline", "memory"]);
    expect(["team", "timeline", "memory", "abilities", "chat", "nope"].map(open)).toEqual(["team", "timeline", "memory", "abilities", "chat", "chat"]);
    expect(MANAGER_TABS.map((t) => tabOf(`#/x?tab=${t}`))).toEqual([...MANAGER_TABS]);
    expect(MANAGER_TABS[0]).toBe("chat"); // open.links leaves the first tab out of the address
    expect([shownTab("chat", true), shownTab("chat", false), shownTab("memory", true)]).toEqual(["team", "chat", "memory"]);
  });

  test("wide: four tabs, Team by default, the chat in a 420px column", () => {
    at(true);
    const html = page();
    expect(count(html, 'role="tab"')).toBe(4);
    expect(selected(html)).toBe("team");
    expect(html).toContain("lg:w-[420px]");
    expect(html).not.toContain("manager-tab-chat");
    at(true, "rules");
    expect(selected(page())).toBe("abilities");
  });

  test("narrow: Chat is a tab and the default; another tab hides the chat but keeps the strips", () => {
    at(false);
    expect(selected(page())).toBe("chat");
    expect(page()).not.toContain('aria-label="Team"');
    at(false, "workers");
    const html = page(props({}, { error: "boom" }));
    expect(selected(html)).toBe("team");
    expect(html).toMatch(/data-region="chat"[^>]*class="hidden"/);
    expect(html.indexOf(">boom<")).toBeLessThan(html.indexOf('data-region="chat"'));
    expect(html).toContain("Message the manager");
  });

  test("the selected tab controls the panel on the page; arrows wrap", () => {
    at(false, "team");
    const html = page();
    const id = /aria-selected="true" aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(id).toBe("manager-panel-team");
    expect(count(html, `id="${id}"`)).toBe(1);
    const all = ["chat", "team", "abilities"] as const;
    expect([nextTab(all, "abilities", "ArrowRight"), nextTab(all, "chat", "ArrowLeft"), nextTab(all, "team", "Home"), nextTab(all, "team", "End"), nextTab(all, "team", "a")]).toEqual(["chat", "abilities", "chat", "abilities", null]);
  });

  test("the chat box and the terminal are on the page exactly once, at any width and tab", () => {
    for (const wide of [true, false]) for (const tab of [undefined, "team", "timeline", "memory", "abilities", "chat"]) {
      at(wide, tab);
      expect([wide, tab, count(page(), "<textarea")]).toEqual([wide, tab, 1]);
      const term = page(props({ mode: "terminal" }));
      expect([wide, tab, count(term, 'data-testid="terminal"'), count(term, "<textarea")]).toEqual([wide, tab, 1, 0]);
    }
  });
});

describe("Team", () => {
  /** The elements of `type` in what `render` returns (one component deep, hooks included). */
  function find<P>(render: () => ReactNode, type: unknown): ReactElement<P>[] {
    let tree: ReactNode = null;
    const Probe = () => { tree = render(); return null; };
    renderToStaticMarkup(createElement(Probe));
    const walk = (n: ReactNode): ReactElement<P>[] => {
      if (Array.isArray(n)) return n.flatMap(walk);
      if (!n || typeof n !== "object" || !("props" in n)) return [];
      const el = n as ReactElement<{ children?: ReactNode }>;
      return [...(el.type === type ? [el as unknown as ReactElement<P>] : []), ...walk(el.props.children)];
    };
    return walk(tree);
  }

  test("Message via manager prefills the chat box and sends nothing", () => {
    at(true);
    const team = find<Parameters<typeof TeamPanel>[0]>(() => ManagerSessionView(props()), TeamPanel)[0]!;
    team.props.onPrefill!("x");
    const texts: string[] = [];
    const live = find<Parameters<typeof LiveWorkers>[0]>(() => TeamPanel({ ...team.props, onPrefill: (t) => void texts.push(t) }), LiveWorkers)[0]!;
    live.props.onMessage!(worker());
    expect(texts).toEqual(["Tell the coder working on 'Fix login': "]);
    renderToStaticMarkup(createElement(Composer, { onSend: (t) => void sent.push(t), sending: false, fill: { text: texts[0]!, n: 1 } }));
    expect(sent).toEqual([]);
    expect(viaManagerText({ type: "coder", description: "" })).toBe("Tell the coder: ");
  });

  test("no chat box, no message button: terminal mode and read-only", () => {
    at(true);
    expect(page()).toContain("Message via manager");
    expect(page(props({ mode: "terminal" }))).not.toContain("Message via manager");
    expect(page(props({}, { readOnly: true }))).not.toContain("Message via manager");
  });

  test("a row shows start, end and result; what the host did not report reads —", () => {
    const row = (w: WorkerView) => renderToStaticMarkup(createElement(WorkerRow, { worker: w, readOnly: false, busy: false, onAct: noop }));
    const done = row(worker({ status: "completed", lastTool: "Edit", endedAt: "2026-11-28T10:05:00Z", result: "All <b>done</b>" }));
    expect(done).toContain("All &lt;b&gt;done&lt;/b&gt;");
    expect(done).toContain('dateTime="2026-11-28T10:05:00Z"');
    expect(count(done, "—")).toBe(0);
    expect(count(row(worker({ description: "" })), "—")).toBe(4); // brief, last tool, end, result
  });
});

describe("Timeline", () => {
  const dec = (id: string, t: string) => ({ id, at: t, project: "/p", managerId: ID, worker: "coder", summary: "Allow commit", decision: "granted" as const, reason: "Needed for the fix", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" as const } });
  const approval = (over: object) => ({ id: "p1", managerId: ID, requestId: "r", tool: "Bash", kind: "tool", input: { command: "secret-cmd" }, createdAt: "2026-11-28T08:00:00Z", expiresAt: null, status: "allowed", by: "loopback", answeredAt: "2026-11-28T12:00:00Z", ...over }) as never;
  const src = {
    managerId: ID,
    decisions: [dec("d1", "2026-11-28T10:00:00Z")],
    agents: [{ id: "a1", parent_agent_id: null, agent_type: "coder", description: "Fix login", first_ts: "2026-11-27T11:00:00Z" }] as never,
    history: [{ ts: "2026-11-28T11:00:00Z", source: "checkpoint", session: ID.slice(0, 8), ops: [] }, { ts: "2026-11-28T11:30:00Z", source: "checkpoint", session: "99999999", ops: [] }, { ts: "2026-11-28T11:40:00Z", source: "owner", ops: [] }] as never,
    approvals: [approval({}), approval({ id: "p2", status: "pending", answeredAt: undefined }), approval({ id: "p3", managerId: "other" }), approval({})],
  };

  test("newest first from the four sources; only this session's, answered, and once each", () => {
    expect(timelineItems(src).map((i) => i.id)).toEqual(["p:p1", "b:2026-11-28T11:00:00Z", "d:d1", "a:a1"]);
    expect(timelineItems({ managerId: ID, agents: [{ id: "x", first_ts: null, parent_agent_id: null, agent_type: null }] as never })).toEqual([]);
  });

  test("the newest 100 only, whatever order the sources came in", () => {
    const many = Array.from({ length: TIMELINE_MAX + 20 }, (_, i) => dec(`d${i}`, new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString()));
    const got = timelineItems({ managerId: ID, decisions: many });
    expect([got.length, got[0]!.id, got.at(-1)!.id]).toEqual([100, "d:d119", "d:d20"]);
    expect(managerDecisionsQuery(ID)).toEqual({ manager: ID, limit: 100 });
  });

  test("one group per day, newest day first", () => {
    const item = (id: string, at: string) => ({ id, at, kind: "decision" as const, title: id });
    const local = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
    const days = byDay([item("a", local(28, 12)), item("b", local(28, 9)), item("c", local(27, 12))], new Date(2026, 10, 28, 15).getTime());
    expect(days.map((d) => [d.label, d.items.map((i) => i.id)])).toEqual([["Today", ["a", "b"]], ["Yesterday", ["c"]]]);
  });

  test("entries carry words, not the approved command; with none it says so", () => {
    const html = renderToStaticMarkup(createElement(TimelineList, { items: timelineItems(src) }));
    for (const t of ["Granted · coder", "Allow commit · Needed for the fix", "Delegated to coder", "Fix login", "Allowed from this computer"]) expect(html).toContain(t);
    expect(html).not.toContain("secret-cmd");
    expect(renderToStaticMarkup(createElement(TimelineList, { items: [] }))).toContain("No activity yet.");
  });
});

describe("Abilities text", () => {
  const cells = (o: object) => Object.fromEntries(["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp", "secrets", "control", "delete"].map((c) => [c, { decision: "default", source: "preset", ...(o as Record<string, object>)[c] }]));
  const rows = [{ row: "coder", kind: "preset", cells: cells({ push: { decision: "deny", source: "override" }, web: { decision: "ask", source: "override" }, git: { decision: "allow", source: "override" } }) }] as never;
  const authority = { delegation: { caps: ["edit"], maxTtlMin: 30 } } as never;
  const lines = (title: string, s: object) => abilities({ manager: { id: ID }, ...s }).find((a) => a.title === title)!.lines;

  test("protection: one text per mode; hand-set cells as sentences", () => {
    const say = (protect: string) => lines("Protection", { policy: { protect, rows: [] } });
    expect(say("off")).toEqual([OFF_TEXT]);
    expect(OFF_TEXT).toBe("Claude Code's own mode decides.");
    expect(say("ask")[0]).toStartWith("Ask me. You are asked before");
    expect(say("manager")[0]).toStartWith("Let the manager decide. A worker needs its manager's OK");
    expect(lines("Protection", { policy: { protect: "off", rows } }).slice(1)).toEqual(["coder must ask before it may use the web.", "coder may use git.", "coder may not push."]);
    expect(lines("Protection", { policy: { protect: "off", rows, config: { enabled: false } } })).toEqual([OFF_TEXT]);
  });

  test("delegation only while the manager decides", () => {
    const say = (protect: string, a: unknown = authority) => lines("What it may grant", { policy: { protect, rows: [] }, authority: a });
    expect(say("manager")).toEqual(["It may grant its workers: Edit files. Each grant lasts up to 30 min."]);
    expect(say("manager", { delegation: { caps: [], maxTtlMin: 30 } })).toEqual(["It may not grant its workers anything."]);
    for (const m of ["off", "ask"]) expect(say(m)).toEqual(["It is not asked to grant permissions in this protection mode."]);
  });

  test("model, budget and team; what has not loaded reads —", () => {
    expect(lines("Model", {})).toEqual(["It runs on the model set for its role."]);
    expect(lines("Model", { manager: { id: ID, model: "opus" } })[0]).toContain("Opus");
    expect(lines("Budget", { budget: { settings: { enabled: false } } })).toEqual(["The budget is off."]);
    const state = { level: "warn", spentTodayUsd: 8, limitTodayUsd: 10, perManager: { [ID]: { level: "warn", spentTodayUsd: 2 } }, at: "" };
    expect(lines("Budget", { budget: { settings: { enabled: true }, state } })).toEqual(["All managers spent est. $8.00 of $10.00 today.", "This manager spent est. $2.00 today.", "Saver mode on."]);
    expect(lines("Team", { workers: [worker(), worker({ status: "failed" })] })).toEqual(["2 workers: 1 running, 0 paused, 1 ended."]);
    expect(lines("Team", { workers: [] })).toEqual(["It has no workers yet."]);
    for (const t of ["Protection", "What it may grant", "Budget", "Team"]) expect(lines(t, {})).toEqual(["—"]);
  });
});
