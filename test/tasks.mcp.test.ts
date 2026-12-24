import { describe, expect, test } from "bun:test";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { TARGET_CLOSED } from "../src/tasks/tasks.inbox.ts";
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
    const r = await run("request_file", { ids: [3], action: "task", title: task.title, priority: 1 });
    expect(r).toEqual({ error: false, text: expect.stringContaining("T-7") });
    expect(r.text).toContain("task: T-7");
    expect(calls[0]).toEqual({ verb: "tasks.file", args: { ids: [3], action: "task", by: "manager:m1", title: task.title, priority: 1 } });
  });

  test("passes a trimmed label and says how to start a note about the task", async () => {
    const { calls, run } = setup(() => ({ state: "filed", task }));
    const r = await run("request_file", { ids: [3], action: "task", title: task.title, label: "  Tautan https " });
    expect((calls[0] as { args: { label: string } }).args.label).toBe("Tautan https");
    expect(r.text).toEndWith("Start a note about it with `[T-7]`.");
  });

  test("a question or a merge passes its fields and reports the state", async () => {
    const { calls, run } = setup((req) => (req.verb === "tasks.file" && req.args.action === "question" ? { state: "question", task: null } : { state: "merged", task }));
    expect((await run("request_file", { ids: [1, 2], action: "question" })).text).toBe("Marked question.");
    expect((await run("request_file", { ids: [4], action: "merge", into: 7 })).text).toContain("merged: T-7");
    expect((calls[1] as { args: { into: number } }).args.into).toBe(7);
  });

  test("a 409 duplicate names the existing T-n and how to go on", async () => {
    const { run } = setup(() => { throw new HostCallError('this looks like T-12 "Add https to links"; merge into it, or pass force to file a new task', 409, "conflict"); });
    const r = await run("request_file", { ids: [3], action: "task", title: "Make https the default for links" });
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

  test("other host errors and a down host are tool errors saying nothing was filed", async () => {
    expect((await setup(() => { throw new HostCallError("title must be 12-120 characters on one line", 400); }).run("request_file", { ids: [1], action: "task", title: "x" })).text)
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

describe("request_file: a title in another language than the owner's", () => {
  const ENGLISH = "Add a dark mode to the settings page for this";
  const INDONESIAN = "Tambah mode gelap untuk halaman ini dan yang lain";
  async function file(title: string, language: string | null, words = "tolong tambah mode gelap di halaman ini") {
    const calls: HostCall[] = [];
    const tools = requestTools({ managerId: "m1", language: () => language, call: async (req) => {
      calls.push(req);
      return req.verb === "tasks.inbox" ? { items: [{ id: 3, channel: "web", text: words, at: 0 }] } : { state: "filed", task: { id: 7, title } };
    } });
    const r = await tools.find((t) => t.name === "request_file")!.handler({ ids: [3], action: "task", title });
    return { calls, text: r.content[0]!.text, error: r.isError === true };
  }

  test("files it anyway and says what the owner reads and how to rename it", async () => {
    const r = await file(ENGLISH, "id");
    expect(r.error).toBe(false);
    expect(r.text).toContain("Filed as filed: T-7");
    expect(r.text).toContain('The owner reads Indonesian: rename it with `claude-manager app change tasks.rename 7 --title "<title in Indonesian>"`.');
    expect(r.calls.map((c) => c.verb)).toEqual(["tasks.file"]);
  });

  test("with no configured language the owner's own words decide", async () => {
    const r = await file(ENGLISH, null);
    expect(r.text).toContain("The owner reads Indonesian");
    expect(r.calls.map((c) => c.verb)).toEqual(["tasks.inbox", "tasks.file"]);
  });

  test("no hint for his language, a short title, names and code, or an unknown language", async () => {
    for (const [title, language, words] of [[INDONESIAN, "id"], ["Rilis versi 3.32.0", "id"], ["Fix `the` OAuth for GitHub", "id"], [ENGLISH, "English"], [ENGLISH, "ja"], [ENGLISH, null, "ok"]] as const) {
      const r = await file(title, language, words);
      expect([title, language, r.text.includes("The owner reads")]).toEqual([title, language, false]);
    }
  });
});

describe("requests_pending", () => {
  test("lists this manager's open rows with channel and age", async () => {
    const at = Date.now() - 5 * 60_000;
    const { calls, run } = setup(() => ({ items: [{ id: 3, channel: "telegram", text: "add https\nto links", at }] }));
    const r = await run("requests_pending", {});
    expect(r.text).toMatch(/^#3 \[telegram, [45] min ago\] add https to links$/);
    expect(calls[0]).toEqual({ verb: "tasks.inbox", args: { managerId: "m1", limit: 50 } });
  });

  test("an empty inbox and a failing host are told plainly", async () => {
    expect((await setup(() => ({ items: [] })).run("requests_pending", {})).text).toBe("No unfiled owner requests.");
    expect((await setup(() => { throw new Error("down"); }).run("requests_pending", {})).error).toBe(true);
  });
});

describe("request_file retitle hint", () => {
  const title = "Add a dark mode to the settings page of the app";
  const file = async (args: Record<string, unknown>, reply: Record<string, unknown>) => {
    const tools = requestTools({ managerId: "m1", language: () => "id", call: async () => ({ state: "filed", task: { id: 7, title }, ...reply }) });
    return (await tools.find((t) => t.name === "request_file")!.handler({ ids: [3], action: "task", title, ...args })).content[0]!.text;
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
