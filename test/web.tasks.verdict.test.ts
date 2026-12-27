import { afterEach, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { managerFor, taskVerdict } from "../src/web/lib/tasks.verdict.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { Task, TaskDetail, TaskHistory } from "../src/tasks/tasks.types.ts";

const NOW = Date.UTC(2026, 11, 28, 12);
const DEC_26 = Date.UTC(2026, 11, 26, 12);
const task = (over: Partial<Task> = {}): Task => ({
  id: 2, parentId: null, project: "-p", cwd: "/p", managerId: "m1", scope: "-p", title: "Send welcome mail", body: "", status: "todo", why: null, priority: 2, source: "owner", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: NOW - 60_000, startedAt: null, doneAt: null, ...over,
});
const row = (id: string, callName: string, over: Partial<ManagerRow> = {}) => ({ id, callName, agent: "manager", projectKey: "-p", cwd: "/p", status: "waiting", createdAt: "2026-12-01", ...over }) as ManagerRow;
const rafi = [row("m1", "Rafi")];
const detail = (t: Partial<Task>, history: TaskHistory[] = []): Pick<TaskDetail, "task" | "history" | "runs"> => ({ task: task(t), history, runs: [] });
const say = (t: Partial<Task>, managers: ManagerRow[] | undefined = rafi, history: TaskHistory[] = []) => {
  const v = taskVerdict(detail(t, history), managers, NOW);
  return [v.title, ...v.buttons.map((b) => b.label)];
};
const comment = (id: number, text: string): TaskHistory => ({ id, taskId: 2, at: id, by: "owner:loopback", kind: "comment", field: null, old: null, new: text, why: null, ref: null });

afterEach(() => setCurrentLang("en"));

test("each state has one sentence and its buttons", () => {
  expect(say({ status: "done", doneAt: DEC_26 })).toEqual(["Done on 26 Dec"]);
  expect(say({ status: "cancelled", updatedAt: DEC_26 })).toEqual(["Cancelled on 26 Dec"]);
  expect(say({ status: "blocked", why: "Waiting for the mail provider", updatedAt: DEC_26 })).toEqual(["Blocked since 26 Dec: Waiting for the mail provider", "Unblock"]);
  expect(say({ status: "review" })).toEqual(["Ready for your check", "Done", "Not right yet"]);
  // Not in "Needs you" (`his` false): the manager checks it, his own request too, until that manager is gone.
  const unlisted = (t: Partial<Task>) => taskVerdict(detail({ status: "review", ...t }), rafi, NOW, undefined, false).title;
  expect(unlisted({})).toBe("Finished. The manager checks it.");
  expect(unlisted({ managerId: null })).toBe("Ready for your check");
  expect(unlisted({ kind: "request", managerId: "old" })).toBe("Ready for your check");
  for (const other of [{ parentId: 1 }, { source: "manager" as const }, { kind: "research" as const }]) expect(unlisted({ ...other, managerId: null })).toBe("Finished. The manager checks it.");
  expect(say({ status: "todo", managerId: null })).toEqual(["Nobody was told about this yet", "Give to Rafi"]);
  expect(say({ status: "in_progress", managerId: "old" })).toEqual(["Its manager no longer exists", "Give to Rafi"]);
  expect(say({ status: "in_progress", updatedAt: NOW - 2 * 86_400_000 })).toEqual(["No progress for 2 days", "Ask Rafi again"]);
  expect(say({ status: "in_progress" })).toEqual(["Rafi is working on it", "Open chat"]);
  expect(say({ status: "todo" })).toEqual(["Rafi has it, not started yet", "Ask Rafi to start"]);
  expect(say({ status: "backlog", managerId: null })).toEqual(["Not planned yet", "Move to To do"]);
});

test("privacy mode hides folders in the written reason and in the quoted comment, unknown counting as on", () => {
  const why = detail({ status: "blocked", why: "Cannot read /Users/dev/code/shop/a.ts", updatedAt: DEC_26 });
  const noted = detail({ status: "blocked", updatedAt: DEC_26 }, [comment(1, "see /Users/dev/code/shop/b.ts")]);
  const title = (d: typeof why, hidePaths?: boolean) => taskVerdict(d, rafi, NOW, hidePaths).title;
  for (const on of [true, undefined]) {
    expect(title(why, on)).toBe("Blocked since 26 Dec: Cannot read …/a.ts");
    expect(title(noted, on)).toBe("Blocked since 26 Dec. Last note: see …/b.ts");
  }
  expect(title(why, false)).toContain("/Users/dev/code/shop/a.ts");
});

test("Indonesian says the same", () => {
  setCurrentLang("id");
  expect(say({ status: "done", doneAt: DEC_26 })).toEqual(["Selesai 26 Des"]);
  expect(say({ status: "todo", managerId: null })).toEqual(["Belum ada yang diberi tahu", "Serahkan ke Rafi"]);
  expect(say({ status: "todo" })).toEqual(["Sudah di Rafi, belum dimulai", "Minta Rafi mulai"]);
  expect(say({ status: "blocked", updatedAt: DEC_26 })).toEqual(["Diblokir sejak 26 Des, alasannya tidak ditulis", "Buka blokir"]);
});

test("an in-progress task whose manager chat is stopped, in error or exited says so", () => {
  const exit = (reason: string) => ({ reason, at: "2026-12-28T00:00:00Z" });
  for (const over of [{ status: "suspended", exit: exit("owner") }, { status: "suspended", exit: exit("crash") }, { status: "exited", exit: exit("owner") }, { status: "waiting", lastTurnOk: false, lastError: { class: "auth", message: "no", at: "2026-12-28T00:00:00Z", next: "owner" } }]) {
    const list = [row("m1", "Rafi", over as Partial<ManagerRow>)];
    expect(say({ status: "in_progress" }, list)).toEqual(["Rafi has stopped", "Open chat"]);
    expect(taskVerdict(detail({ status: "in_progress" }), list, NOW).level).toBe("warn");
  }
  setCurrentLang("id");
  expect(say({ status: "in_progress" }, [row("m1", "Rafi", { status: "exited" })])[0]).toBe("Rafi berhenti");
});

test("a blocked task without a reason quotes the newest comment as a note, else says none was written", () => {
  const history = [comment(1, "old"), comment(3, "asked the provider")];
  expect(say({ status: "blocked", updatedAt: DEC_26 }, rafi, history)[0]).toBe("Blocked since 26 Dec. Last note: asked the provider");
  expect(say({ status: "blocked", updatedAt: DEC_26 })[0]).toBe("Blocked since 26 Dec, no reason was written");
});

test("without a manager in the project the button starts one; an unread list claims nothing", () => {
  expect(say({ managerId: null }, [row("x", "Sari", { projectKey: "-other" })])).toEqual(["Nobody was told about this yet", "Start a manager"]);
  expect(taskVerdict(detail({ managerId: null }), undefined, NOW).buttons).toEqual([]);
  expect(taskVerdict(detail({ status: "in_progress", managerId: "m9" }), undefined, NOW).title).toBe("Its manager is working on it");
});

test("cases 12 and 13: a request in review follows the host's flag, and without the field guesses from the manager", () => {
  const of = (over: Partial<Task>, flag: { yourCheck?: boolean } = {}) => taskVerdict({ ...detail({ status: "review", ...over }), ...flag }, rafi, NOW, undefined, false);
  const his = of({}, { yourCheck: true });
  expect([his.level, his.title, his.quiet, ...his.buttons.map((b) => b.act)]).toEqual(["warn", "Ready for your check", undefined, "accept", "sendBack"]);
  expect(of({ managerId: "old" }, { yourCheck: false })).toMatchObject({ level: "info", quiet: true });
  expect(of({ managerId: null })).toMatchObject({ level: "warn" });
  expect(of({})).toMatchObject({ level: "info", quiet: true });
});

test("a step in review that waits for his answer says so, with the same buttons", () => {
  const of = (waitsOnYou?: true) => taskVerdict({ ...detail({ status: "review", parentId: 1, assigneeName: "ann" }), ...(waitsOnYou && { waitsOnYou }) }, rafi, NOW, undefined, false);
  expect(of(true)).toMatchObject({ level: "warn", title: "Ann finished. It waits for your answer." });
  expect(of(true).buttons).toEqual(of().buttons);
  expect(of()).toMatchObject({ level: "info", title: "Ann finished. The manager checks it." });
  setCurrentLang("id");
  expect(of(true).title).toBe("Ann selesai. Menunggu jawaban Anda.");
});

test("managerFor picks the newest live manager of the project", () => {
  const list = [row("a", "Ana"), row("b", "Sari", { createdAt: "2026-12-05" }), row("c", "Gone", { createdAt: "2026-12-09", status: "exited" }), row("d", "Other", { createdAt: "2026-12-10", projectKey: "-q" })];
  expect(managerFor(task(), list)?.id).toBe("b");
  expect(managerFor(task({ project: "-none" }), list)).toBeNull();
});
