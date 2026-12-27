import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow as ManagerRecord } from "../src/server/managers.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { notInTable, plainSessions } from "../src/web/components/live.outside.tsx";
import { ManagerList } from "../src/web/components/managers.list.tsx";
import { ManagerPeek } from "../src/web/components/managers.peek.tsx";
import { managerFace, managerRole, teamOf } from "../src/web/components/managers.persona.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { ManagerProfile } from "../src/web/components/managers.profile.tsx";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

// test-only fixtures
const team = (id: string, over: Partial<DivisionView> = {}): DivisionView => ({
  id, name: id === "default" ? "Default" : id[0]!.toUpperCase() + id.slice(1), purpose: "UI work", manager: "manager", agent: id === "default" ? "manager" : `${id}-manager`,
  implicit: id === "default", roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [], ...over,
});
const TEAMS = [team("default", { roster: ["architect", "coder", "reviewer"] }), team("frontend")];
const rec = (id: string, over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd: `/Users/dev/code/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t", agentId: null, type: "coder", description: "Fix checkout", status: "running", by: null, startedAt: "2026-11-28T10:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
const rows = (managers: ManagerRecord[]) => unifiedRows({ managers, others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).running;
const noop = () => {};

describe("manager persona", () => {
  test("a division manager wears its division's manager persona, never its role id or a path", () => {
    const fe = managerPersona("frontend-manager");
    expect(managerFace("frontend-manager", "shop-web", TEAMS)).toMatchObject({ role: "frontend-manager", nickname: fe.nickname, icon: fe.icon, line: "Frontend manager · shop-web" });
    expect(fe.nickname).not.toBe("Max"); // a division manager has its own name and face
    expect(managerFace("manager", "billing", TEAMS).icon).toBeNull();
    expect(managerFace("manager", "billing", TEAMS)).toMatchObject({ nickname: "Max", line: "Manager · billing" });
    expect(managerFace("frontend-manager", "shop-web", [], "Frontend").line).toBe("Frontend manager · shop-web"); // before the list loads
    expect(managerRole("data-manager", [team("data", { manager: "researcher" })])).toBe("researcher");
    expect(managerFace("ui-ux", "app", TEAMS)).toMatchObject({ nickname: "ui-ux", line: "Main agent · app" });
    expect(teamOf("manager", TEAMS)?.id).toBe("default");
  });
});

describe("managers list rows", () => {
  const html = (over: object = {}) => renderToStaticMarkup(
    <ManagerList rows={rows([rec("shop", { agent: "frontend-manager", division: "Frontend", status: "working" }), rec("api")])} caption="Running" canWrite ctl={{ busyId: null, pending: {} } as never}
      ask={noop} health={{}} selfWork={{}} busyId={null} onContinue={noop} teams={TEAMS} {...over} />);

  test("each row is a bot: persona, division and project, the folder only in the tooltip; no raw role id", () => {
    const h = html();
    expect(h).toContain("Frontend manager · shop");
    expect(h).toContain("Manager · api");
    expect(h).toContain('title="~/code/shop"');
    expect(h).not.toContain(">frontend-manager<");
    expect(h).toContain(">Manager<"); // the column is the manager, not the project
  });

  test("live workers show as faces with their activity; none is a dash", () => {
    const h = html({ workersOf: { shop: [worker(), worker({ taskId: "u", type: "tester", status: "completed" })] } });
    expect(h).toContain('aria-label="Working for shop: Cody"');
    expect(h).toContain('data-act="think"');
    expect(h).toContain(">—<");
  });

  test("each row says what happens; the status label only names the dot", () => {
    const h = html();
    expect(h).toContain(">What is happening<");
    expect(h).toContain('aria-label="Working"');
    expect(h).not.toContain(">Idle<");
    expect(h).toContain("Ready since ");
    expect(h).toMatch(/aria-label="Working"[^>]*><span data-act="think"/); // the picture of what it does, in the dot's place
    expect(h).toMatch(/aria-label="Idle"[^>]*><span data-act="asleep"/);
    expect(h).not.toContain("size-2 shrink-0 rounded-full");
  });

  test("Answer shows only for a manager that waits, and not read-only", () => {
    expect(html()).not.toContain(">Answer</a>");
    const waits = { rows: rows([rec("shop", { status: "needs_you" })]) };
    expect(html(waits).match(/href="#\/managers\/shop"[^>]*>Answer<\/a>/g)).toHaveLength(2); // table + phone card
    expect(html({ ...waits, canWrite: false })).not.toContain(">Answer</a>");
    expect(html({ ...waits, canWrite: false })).toContain("Waits for your answer");
  });

  test("with a peek handler every row offers Peek", () => {
    expect(html({ onPeek: noop }).match(/aria-label="Peek at /g)?.length).toBe(4); // table + phone card, two rows
    expect(html()).not.toContain("Peek at");
  });
});

describe("peek panel", () => {
  const [row] = rows([rec("shop", { agent: "frontend-manager", division: "Frontend", status: "working" })]);
  test("who it is, who works for it, its team with presence, and the way in", () => {
    const h = renderToStaticMarkup(<ManagerPeek row={row!} teams={TEAMS} workers={[worker()]} onClose={noop} />);
    for (const s of [managerPersona("frontend").nickname, "Frontend manager · shop", "Working now", "Fix checkout", "Team", "Tess", "See the team", 'href="#/divisions/frontend"', `Open ${managerPersona("frontend").nickname}`, "Open in Workspace"]) expect(h).toContain(s);
    expect(h).toMatch(/Cody<span class="sr-only">, Working</); // the roster lights up who works for it
  });
  test("a paused helper shows paused, not waiting for you", () => {
    const h = renderToStaticMarkup(<ManagerPeek row={row!} teams={TEAMS} workers={[worker({ status: "paused" })]} onClose={noop} />);
    expect(h).toContain('data-act="paused"');
    expect(h).not.toContain('data-act="you"');
  });
  test("closed without a row", () => {
    expect(renderToStaticMarkup(<ManagerPeek row={null} teams={TEAMS} onClose={noop} />)).not.toContain("Working now");
  });
});

describe("summary", () => {
  test("the summary shows who works now instead of the host state", () => {
    const h = renderToStaticMarkup(<SummaryStrip host="running" attention={[]} canWrite running={1} working={[{ name: "coder", presence: "working" }]} />);
    expect(h).toContain("Working now");
    expect(h).toContain("Cody");
    expect(h).not.toContain("Host");
  });
});

describe("live sessions", () => {
  test("an outside session already in the table is not listed again", () => {
    const items = plainSessions([{ sessionId: "a", kind: "session" }, { sessionId: "b", kind: "session" }, { sessionId: "m", kind: "manager" }] as const);
    expect(notInTable(items, new Set(["a"])).map((o) => o.sessionId)).toEqual(["b"]);
  });
});

describe("division manager profile", () => {
  test("a division's manager has a read-only profile: persona, purpose, roster and the division link", () => {
    const h = renderToStaticMarkup(<ManagerProfile team={TEAMS[1]!} teams={TEAMS} tick={0} />);
    const fe = managerPersona("frontend").nickname;
    for (const s of ["<h1", `>${fe}<`, "Frontend manager", "UI work", `Who ${fe} can hand work to`, "Cody", "Tess", 'href="#/divisions/frontend"', `${fe} is not running`]) expect(h).toContain(s);
  });
});
