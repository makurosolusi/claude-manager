import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CentralHandoff, CentralOverview, CentralProject } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { CentralOverviewView } from "../src/web/components/central.side.tsx";
import { handoffState, projectState, readCentralOverview, type OverviewState } from "../src/web/lib/central.overview.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";

afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-12-24T12:00:00Z");
type Status = NonNullable<CentralProject["manager"]>["status"];
const project = (name: string, status: Status | null, openTasks = 0): CentralProject => ({
  project: name, projectKey: name, cwd: `/p/${name}`, openTasks, topTasks: [], reports: [], notes: [],
  manager: status && { id: `m-${name}`, label: name, status, lastActivity: null },
});
const handoff = (over: Partial<CentralHandoff> = {}): CentralHandoff => ({ id: 1, at: NOW - 3 * 60_000, project: "shop", managerId: "m-shop", text: "Fix the checkout", delivered: "turn", tasks: [], report: null, ...over });
const need = (managerId: string) => ({ key: "k", managerId }) as NeedItem;

const data: CentralOverview = {
  projects: [project("zoff", null), project("calm", "waiting"), project("busy", "working", 1), project("asks", "waiting", 2), project("jam", "stuck")],
  more: 0, handoffs: [],
};
const html = (state: OverviewState) => renderToStaticMarkup(<CentralOverviewView state={state} onRetry={() => {}} rows={[]} needs={[need("m-asks")]} now={NOW} onNavigate={() => {}} />);

test("projects are listed stuck, needs you, working, idle, off, and a row opens that manager's chat", () => {
  const out = html({ data, problem: null });
  const at = ["jam", "asks", "busy", "calm", "zoff"].map((n) => out.indexOf(`>${n}<`));
  expect(at.every((i) => i > -1)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(out).toContain('href="#/workspace?chat=m-jam"');
  expect(out).not.toContain("chat=m-zoff");
  expect(out).toContain("No manager yet");
  expect(out).toContain("2 open tasks");
});

test("the live row wins over the answer, and stuck stays ahead of a waiting item", () => {
  const row = (status: string) => ({ id: "m-a", status, createdAt: "2026-12-24T11:00:00Z", lastEventAt: null, exit: null }) as unknown as ManagerRow;
  expect(projectState(project("a", "waiting"), [row("working")], [], NOW)).toBe("working");
  expect(projectState(project("a", "working"), [row("stuck")], [need("m-a")], NOW)).toBe("stuck");
  expect(projectState(project("a", "exited"), [], [], NOW)).toBe("off");
  expect(projectState(project("a", "suspended"), [], [], NOW)).toBe("idle");
});

test("a handoff shows its most urgent task, else the report, else whether it was sent", () => {
  expect(handoffState(handoff({ tasks: [{ id: 1, status: "done" }, { id: 2, status: "blocked" }], report: { kind: "info", title: "x", at: NOW } }))).toBe("blocked");
  expect(handoffState(handoff({ report: { kind: "info", title: "x", at: NOW } }))).toBe("reported");
  expect(handoffState(handoff({ delivered: "note" }))).toBe("sent");
  expect(handoffState(handoff({ delivered: "held" }))).toBe("held");
});

test("handed-out work carries its last report, in English and Indonesian", () => {
  const state: OverviewState = { data: { ...data, handoffs: [handoff({ report: { kind: "info", title: "Checkout works", at: NOW } })] }, problem: null };
  const en = html(state);
  expect(en).toContain("Fix the checkout");
  expect(en).toContain("last report: Checkout works");
  expect(en).toContain('href="#/workspace?chat=m-shop"');
  setCurrentLang("id");
  const id = html(state);
  for (const word of ["Projects", "Diserahkan", "laporan terakhir: Checkout works", "Menunggu Anda", "Bekerja", "Menganggur", "Belum ada manager"]) expect(id).toContain(word);
});

test("empty sections are not drawn; one line stands for all three", () => {
  const state: OverviewState = { data: { projects: [], more: 0 }, problem: null };
  const out = html(state);
  expect(out).toContain("Ask Central to pass work to a project.");
  for (const heading of ["Projects", "Handed out", "News"]) expect(out).not.toContain(heading);
  expect(html({ data, problem: null })).not.toContain("Ask Central");
  setCurrentLang("id");
  expect(html(state)).toContain("Minta Central meneruskan pekerjaan ke proyek.");
});

test("loading, error and a stopped service each have their own words; old data stays", () => {
  expect(html({ data: null, problem: null })).toContain("Loading your projects");
  const failed = html({ data: null, problem: "error" });
  expect(failed).toContain("could not be loaded");
  expect(failed).toContain("Try again");
  // A stopped service is said once by "Today", above; this column adds no line and no retry of its own.
  expect(html({ data: null, problem: "down" })).not.toContain("Try again");
  const stopped = html({ data, problem: "down" });
  expect(stopped).toContain("may be out of date");
  expect(stopped).not.toContain("Try again");
  const stale = html({ data, problem: "error" });
  expect(stale).toContain("may be out of date");
  expect(stale).toContain(">jam<");
  setCurrentLang("id");
  expect(html({ data: null, problem: "error" })).toContain("Coba lagi");
});

test("a read keeps the last answer when it fails and tells a stopped service apart", async () => {
  expect(await readCentralOverview(null, async () => data)).toEqual({ data, problem: null });
  const down = () => Promise.reject(new FilesError("GET", "/api/central", 503, "off", "host-down"));
  expect(await readCentralOverview(data, down)).toEqual({ data, problem: "down" });
  const warn = console.warn;
  const logged: unknown[] = [];
  console.warn = (line: unknown) => void logged.push(line);
  try {
    expect(await readCentralOverview(null, () => Promise.reject(new Error("boom")))).toEqual({ data: null, problem: "error" });
  } finally {
    console.warn = warn;
  }
  expect(logged).toEqual(["central overview: GET /api/central failed: boom"]);
});
