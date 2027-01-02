import { describe, expect, test } from "bun:test";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { STILL_WRONG_UNSAID, TARGET_CLOSED } from "../src/tasks/tasks.inbox.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";

type Handler = (req: HostCall) => unknown;
function setup(handle: Handler) {
  const calls: HostCall[] = [];
  const tools = requestTools({ managerId: "m1", call: async (req) => { calls.push(req); return handle(req); } });
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.find((t) => t.name === name)!.handler(args);
    return { error: r.isError === true, text: r.content[0]!.text };
  };
  return { calls, run };
}
const task = { id: 7, title: "Add https to example.com links" };

describe("request_file", () => {
  test("files a new task and says which T-n to put in briefs", async () => {
    const { calls, run } = setup(() => ({ state: "filed", task }));
    const r = await run("request_file", { ids: [3], action: "task", minutes: 15, title: task.title, priority: 1 });
    expect(r).toEqual({ error: false, text: expect.stringContaining("T-7") });
    expect(r.text).toContain("task: T-7");
    expect(calls[0]).toEqual({ verb: "tasks.file", args: { ids: [3], action: "task", by: "manager:m1", title: task.title, priority: 1, minutes: 15 } });
  });

  test("passes a trimmed label and says how to start a note about the task", async () => {
    const { calls, run } = setup(() => ({ state: "filed", task }));
    const r = await run("request_file", { ids: [3], action: "task", minutes: 15, title: task.title, label: "  Tautan https " });
    expect((calls[0] as { args: { label: string } }).args.label).toBe("Tautan https");
    expect(r.text).toEndWith("Start a note about it with `[T-7]`.");
  });

  test("a question or a merge passes its fields and reports the state", async () => {
    const { calls, run } = setup((req) => (req.verb === "tasks.file" && req.args.action === "question" ? { state: "question", task: null } : { state: "merged", task }));
    expect((await run("request_file", { ids: [1, 2], action: "question" })).text).toBe("Marked question.");
    expect((await run("request_file", { ids: [4], action: "merge", into: 7 })).text).toContain("merged: T-7");
    expect((calls[1] as { args: { into: number } }).args).toEqual({ ids: [4], action: "merge", by: "manager:m1", into: 7 } as never);
  });

  test("passes the wishes, and the answer and force of a question", async () => {
    const { calls, run } = setup((req) => (req.verb === "tasks.file" && req.args.action === "question" ? { state: "question", task: null } : { state: "filed", task }));
    expect((await run("request_file", { ids: [3], action: "task", minutes: 15, title: task.title, wishes: ["Dark mode", "Export"] })).text).toStartWith("Filed as filed: T-7");
    await run("request_file", { ids: [4], action: "question", answer: "Yes, on Friday.", force: true });
    expect(calls.filter((c) => c.verb === "tasks.file").map((c) => c.args)).toEqual([
      { ids: [3], action: "task", by: "manager:m1", title: task.title, wishes: ["Dark mode", "Export"], minutes: 15 },
      { ids: [4], action: "question", by: "manager:m1", force: true, answer: "Yes, on Friday." },
    ] as never);
  });

  test("the host's refusal of a question without an answer reaches the manager", async () => {
    const { run } = setup(() => { throw new HostCallError("give `answer`: what you told him, in one line of at most 300 characters", 400); });
    expect(await run("request_file", { ids: [4], action: "question" })).toEqual({ error: true, text: "request_file failed: give `answer`: what you told him, in one line of at most 300 characters. Nothing was filed." });
  });

  test("a 409 duplicate names the existing T-n and how to go on", async () => {
    const { run } = setup(() => { throw new HostCallError('this looks like T-12 "Add https to links"; merge into it, or pass force to file a new task', 409, "conflict"); });
    const r = await run("request_file", { ids: [3], action: "task", minutes: 15, title: "Make https the default for links" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Already on the board as T-12");
    expect(r.text).toContain('action "merge" and into: 12');
  });

  test("a 409 for a closed merge target says to file a new task, not to retry the merge", async () => {
    const { run } = setup(() => { throw new HostCallError("T-793 is done; file a new task instead", 409, TARGET_CLOSED); });
    const r = await run("request_file", { ids: [3], action: "merge", into: 793 });
    expect(r.error).toBe(true);
    expect(r.text).toContain("T-793 is closed, so nothing can be merged into it");
    expect(r.text).toContain('action "task"');
    expect(r.text).not.toContain("Already on the board");
    expect(r.text).not.toContain('Retry with action "merge"');
  });

  test("a merge into a request that goes in circles ends with what to do first", async () => {
    const filed = { state: "merged", task: { id: 7, title: "Web page in the window" } };
    const answer = async (more: object) => (await setup(() => ({ ...filed, ...more })).run("request_file", { ids: [4], action: "merge", into: 7 })).text;
    const plain = await answer({});
    expect(plain).not.toContain("circles");
    expect(await answer({ circles: 5 })).toBe(`${plain}\nHe says it goes in circles: no more work on it before you have searched the internet and saved a note: claude-manager rethink new --task T-5.`);
  });

  test("stillWrong goes to the host, also when false; a string is refused", async () => {
    const { calls, run } = setup(() => ({ state: "merged", task }));
    for (const stillWrong of [true, false]) await run("request_file", { ids: [4], action: "merge", into: 7, stillWrong });
    const files = () => calls.filter((c) => c.verb === "tasks.file");
    expect(files().map((c) => (c.args as { stillWrong?: boolean }).stillWrong)).toEqual([true, false]);
    expect(await run("request_file", { ids: [4], action: "merge", into: 7, stillWrong: "yes" })).toEqual({ error: true, text: "stillWrong must be true or false. Nothing was filed." });
    expect(files()).toHaveLength(2);
  });

  test("a merge after ended work without stillWrong is refused in one line", async () => {
    const ask = "Say with stillWrong whether he means that finished work still fails (true) or asks for something new (false).";
    const { run } = setup(() => { throw new HostCallError(ask, 409, STILL_WRONG_UNSAID); });
    expect(await run("request_file", { ids: [4], action: "merge", into: 7 })).toEqual({ error: true, text: `${ask} Nothing was filed.` });
  });

  test("other host errors and a down host are tool errors saying nothing was filed", async () => {
    expect((await setup(() => { throw new HostCallError("title must be 12-120 characters on one line", 400); }).run("request_file", { ids: [1], action: "task", minutes: 15, title: "x" })).text)
      .toMatch(/title must be 12-120.*Nothing was filed/);
    const down = await setup(() => { throw new Error("ECONNREFUSED"); }).run("request_file", { ids: [1], action: "question" });
    expect(down).toMatchObject({ error: true });
    expect(down.text).toMatch(/not reachable.*Nothing was filed/);
  });

  test("bad arguments never reach the host", async () => {
    const { calls, run } = setup(() => ({}));
    expect((await run("request_file", { ids: [], action: "task" })).text).toMatch(/ids must be 1-10/);
    expect((await run("request_file", { ids: [1.5], action: "task" })).error).toBe(true);
    expect((await run("request_file", { ids: [1], action: "drop" })).text).toMatch(/action must be one of: task, merge, question/);
    expect(calls).toHaveLength(0);
  });
});

describe("the size and the place", () => {
  const row = (id: number, pos: number, size: string, o: Record<string, unknown> = {}) =>
    ({ id, title: `Request ${id}`, kind: "request", status: "todo", priority: 2, managerId: "m1", parentId: null, turn: "manager", why: "", pos, of: 3, size, planned: { light: 15, medium: 60, hard: 240 }[size], worked: 0, updatedAt: 1, ...o });
  const withRows = (rows: unknown[], reply: unknown) => setup((req) => (req.verb === "tasks.hanging" ? { rows, counts: {}, more: 0 } : reply));
  const file = async (rows: unknown[]) => (await withRows(rows, { state: "filed", task }).run("request_file", { ids: [3], action: "task", title: task.title, minutes: 15 })).text;

  test("8: minutes that are missing or no whole number from 1 to 10000 are refused in one sentence, nothing filed", async () => {
    const { calls, run } = setup(() => ({ state: "filed", task }));
    for (const minutes of [undefined, 0, 2.5, "15", 10_001, null]) {
      const r = await run("request_file", { ids: [3], action: "task", title: task.title, ...(minutes === undefined ? {} : { minutes }) });
      expect(r).toEqual({ error: true, text: "minutes is required: your own estimate of the whole work, a whole number from 1 to 10000 (for example 15). Nothing was filed." });
    }
    expect((await run("request_file", { ids: [3], action: "merge", into: 7, minutes: 0 })).error).toBe(true);
    expect(calls).toHaveLength(0);
    await run("request_file", { ids: [3], action: "merge", into: 7, minutes: 90 });
    expect(calls[0]!.args).toMatchObject({ minutes: 90 });
  });

  test("a light one names the hard one it goes before, a hard one the light ones that go first", async () => {
    expect(await file([row(7, 1, "light"), row(8, 2, "medium"), row(9, 3, "hard")])).toContain('". Size: light, ~15 min; place 1 of 3, before the hard T-9 "Request 9". Put');
    expect(await file([row(1, 1, "light"), row(2, 2, "light", { turn: "owner" }), row(3, 3, "light"), row(7, 4, "hard", { of: 4 })])).toContain("Size: hard, ~4 h; place 4 of 4; 2 light ones go first: T-1, T-3. Put");
    expect(await file([row(7, 1, "medium", { of: 1 })])).toContain("Size: medium, ~60 min; place 1 of 1. Put");
    for (const rows of [[], [row(1, 1, "light")], [row(7, 1, "light", { size: undefined })]]) expect(await file(rows)).toContain('links". Put');
  });

  test("a place that cannot be read never makes a filing or a close look failed", async () => {
    const { run } = setup((req) => {
      if (req.verb === "tasks.hanging") throw new HostCallError("busy", 500);
      return req.verb === "tasks.close" ? { tasks: [{ id: 5, source: "owner", parentId: null, kind: "request" }] } : { state: "filed", task };
    });
    expect(await run("request_file", { ids: [3], action: "task", title: task.title, minutes: 15 })).toMatchObject({ error: false, text: expect.stringContaining("Filed as filed: T-7") });
    expect(await run("tasks_close", { ids: [5], as: "done", reason: "merged", evidence: "abc", result: "Works." })).toEqual({ error: false, text: "Closed as done: T-5." });
  });

  test("9: closing the last request that is not hard says what is left, and only then", async () => {
    const hard = row(9, 1, "hard", { turn: "working", worked: 300, planned: 45 });
    const own = { id: 5, source: "owner", parentId: null, kind: "request" };
    const close = async (rows: unknown[], as = "done", closed: unknown = own) =>
      (await withRows(rows, { tasks: [closed] }).run("tasks_close", { ids: [5], as, reason: "merged", evidence: "abc", result: "Works." })).text;
    expect(await close([hard, row(4, 2, "light", { turn: "owner" })])).toBe('Closed as done: T-5. Only hard work is left: T-9 "Request 9" (hard, ~45 min planned, 5 h worked). '
      + "Tell him in one line what is ready and what is left, so he can choose a release without it.");
    for (const text of [await close([row(8, 1, "medium"), hard]), await close([])]) expect(text).toBe("Closed as done: T-5.");
    expect(await close([hard], "cancelled")).toBe("Closed as cancelled: T-5.");
    expect(await close([hard], "done", { ...own, parentId: 9 })).toBe("Closed as done: T-5.");
  });
});

describe("request_file: a title in another language than the owner's", () => {
  const ENGLISH = "Add a dark mode to the settings page for this";
  const INDONESIAN = "Tambah mode gelap untuk halaman ini dan yang lain";
  async function file(title: string, language: string | null, words = "tolong tambah mode gelap di halaman ini") {
    const calls: HostCall[] = [];
    const tools = requestTools({ managerId: "m1", language: () => language, call: async (req) => {
      calls.push(req);
      return req.verb === "tasks.inbox" ? { items: [{ id: 3, channel: "web", text: words, at: 0 }] } : { state: "filed", task: { id: 7, title } };
    } });
    const r = await tools.find((t) => t.name === "request_file")!.handler({ ids: [3], action: "task", minutes: 15, title });
    return { calls, text: r.content[0]!.text, error: r.isError === true };
  }

  test("files it anyway and says what the owner reads and how to rename it", async () => {
    const r = await file(ENGLISH, "id");
    expect(r.error).toBe(false);
    expect(r.text).toContain("Filed as filed: T-7");
    expect(r.text).toContain('The owner reads Indonesian: rename it with `claude-manager app change tasks.rename 7 --title "<title in Indonesian>"`.');
    expect(r.calls.map((c) => c.verb)).toEqual(["tasks.file", "tasks.hanging"]);
  });

  test("with no configured language the owner's own words decide", async () => {
    const r = await file(ENGLISH, null);
    expect(r.text).toContain("The owner reads Indonesian");
    expect(r.calls.map((c) => c.verb)).toEqual(["tasks.inbox", "tasks.file", "tasks.hanging"]);
  });

  test("no hint for his language, a short title, names and code, or an unknown language", async () => {
    for (const [title, language, words] of [[INDONESIAN, "id"], ["Rilis versi 3.32.0", "id"], ["Fix `the` OAuth for GitHub", "id"], [ENGLISH, "English"], [ENGLISH, "ja"], [ENGLISH, null, "ok"]] as const) {
      const r = await file(title, language, words);
      expect([title, language, r.text.includes("The owner reads")]).toEqual([title, language, false]);
    }
  });
});

describe("requests_pending", () => {
  const counts = { open: 0, working: 0, manager: 0, owner: 0, until: 0, undecided: 0, material: 0 };
  const none = { rows: [], counts, more: 0 };
  const row = (id: number, pos: number, o: Record<string, unknown> = {}) =>
    ({ id, title: "Wire the first part", kind: "task", status: "todo", priority: 2, managerId: "m1", parentId: null, turn: "manager", why: "not started", pos, of: 3, updatedAt: 1, ...o });
  const message = (id: number) => ({ id, channel: "telegram", text: "add https\nto links", at: Date.now() - 5 * 60_000 });
  const answer = (items: unknown[], open: unknown) => setup((req) => (req.verb === "tasks.inbox" ? { items } : open));

  test("lists the messages first, then the open work with whose turn it is", async () => {
    const { calls, run } = answer([message(3)], {
      rows: [
        row(2061, 1, { kind: "request", status: "in_progress", turn: "working", why: "a helper is working", title: "Nothing is forgotten" }),
        row(2070, 2, { kind: "step", parentId: 2061 }),
        row(2071, 3, { turn: "owner", why: "waits on the owner" }),
      ],
      counts: { ...counts, open: 3, working: 1, manager: 1, owner: 1, material: 12 },
      more: 0,
    });
    const r = await run("requests_pending", {});
    expect(r.text.replace(/[45] min/, "5 min")).toBe([
      "#3 [telegram, 5 min ago] add https to links",
      "",
      "Open work: 3 (1 working, 1 yours, 1 waits on the owner). Not counted: 12 documents and notes.",
      "1/3 T-2061 [request, in progress, working] Nothing is forgotten: a helper is working",
      "2/3 T-2070 [step of T-2061, todo, yours] Wire the first part: not started",
      "3/3 T-2071 [task, todo, waits on the owner] Wire the first part: waits on the owner",
    ].join("\n"));
    expect(calls).toEqual([{ verb: "tasks.inbox", args: { managerId: "m1", limit: 50 } }, { verb: "tasks.hanging", args: { managerId: "m1", limit: 50 } }]);
  });

  test("the size of a request stands in its brackets, nothing for a medium one without an estimate", async () => {
    const rows = [
      row(1, 1, { kind: "request", size: "light", planned: 15, worked: 0 }), row(2, 2, { kind: "step", parentId: 1, size: "light", planned: 15, worked: 0 }),
      row(3, 3, { kind: "request", size: "medium", planned: null, worked: 40 }), row(4, 4, { kind: "request", size: "hard", planned: 45, worked: 300 }),
    ];
    const { text } = await answer([], { rows, counts: { ...counts, open: 4, manager: 4 }, more: 0 }).run("requests_pending", {});
    expect(text.split("\n").slice(-4).map((l) => l.slice(l.indexOf("["), l.indexOf("]") + 1))).toEqual([
      "[request, todo, yours; light, ~15 min]", "[step of T-1, todo, yours]", "[request, todo, yours]", "[request, todo, yours; hard, ~45 min planned, 5 h worked]"]);
  });

  test("no message and no open work are both said", async () => {
    expect((await answer([], none).run("requests_pending", {})).text).toBe("No unfiled owner requests.\n\nNo open work.");
  });

  test("says how many rows of each list the limit left out", async () => {
    const { calls, run } = answer([message(1), message(2), message(3)], { rows: [row(1, 1)], counts: { ...counts, open: 3, manager: 3 }, more: 2 });
    const { text } = await run("requests_pending", { limit: 1 });
    expect(text).toContain("(2 more messages; ask with a higher limit)");
    expect(text).not.toContain("#2 ");
    expect(text.split("\n").at(-1)).toBe("(2 more; ask with a higher limit)");
    expect(calls[1]!.args).toEqual({ managerId: "m1", limit: 1 });
  });

  test("a title is one line, masked and cut at 80", async () => {
    const secret = "sk-ant-api03-AbCdEf0123456789AbCdEf0123456789AbCdEf0123456789";
    const title = `Rotate\nthe key ${secret} ${"and more ".repeat(20)}`.slice(0, 200);
    const { text } = await answer([], { rows: [row(5, 1, { title })], counts: { ...counts, open: 1, manager: 1 }, more: 0 }).run("requests_pending", {});
    const line = text.split("\n").at(-1)!;
    expect(line).toStartWith("1/3 T-5 [task, todo, yours] Rotate the key ");
    expect(line).not.toContain("AbCdEf0123456789");
    expect(line.slice(line.indexOf("] ") + 2, line.lastIndexOf(": "))).toHaveLength(81);
  });

  test("an older host still gets the messages, with why the open work is missing", async () => {
    const { run } = setup((req) => {
      if (req.verb === "tasks.inbox") return { items: [message(3)] };
      throw new HostCallError('unknown verb "tasks.hanging"', 400);
    });
    const r = await run("requests_pending", {});
    expect(r.error).toBe(false);
    expect(r.text).toContain("#3 [telegram");
    expect(r.text.split("\n").at(-1)).toBe('Open work could not be read: unknown verb "tasks.hanging"');
  });

  test("a host that is down is an error", async () => {
    expect((await setup(() => { throw new Error("down"); }).run("requests_pending", {})).error).toBe(true);
  });
});

describe("request_file retitle hint", () => {
  const title = "Add a dark mode to the settings page of the app";
  const file = async (args: Record<string, unknown>, reply: Record<string, unknown>) => {
    const tools = requestTools({ managerId: "m1", language: () => "id", call: async () => ({ state: "filed", task: { id: 7, title }, ...reply }) });
    return (await tools.find((t) => t.name === "request_file")!.handler({ ids: [3], action: "task", minutes: 15, title, ...args })).content[0]!.text;
  };

  test("asks for a short name when one was given or the request has one", async () => {
    expect(await file({ label: "Dark mode" }, {})).toContain('--label "<short name>"');
    expect(await file({}, { label: "Dark mode" })).toContain('--label "<short name>"');
    expect(await file({}, {})).not.toContain("--label");
  });

  test("no hint when the owner's title was kept", async () => {
    expect(await file({}, { kept: true })).not.toContain("The owner reads");
  });
});
