import { afterEach, describe, expect, test } from "bun:test";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { Projects } from "../src/host/shadow.project.ts";
import { ChangeTracker } from "../src/host/shadow.track.ts";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { makeProject, put } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";
import { join } from "node:path";
import { rmSync } from "node:fs";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: GIT_ENV });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

describe("all the work of one reply", () => {
  const home = useTempHome();
  const trackers: ChangeTracker[] = [];
  afterEach(async () => { await Promise.all(trackers.splice(0).map((t) => t.settled())); });

  function chat(root: string, id = "m1") {
    const emitted: ChangeEntry[] = [];
    const projects = new Projects({ home: join(home.home, "store") });
    const tracker = new ChangeTracker({ projects, log: () => undefined, emit: (_m, entry) => void emitted.push(entry) });
    trackers.push(tracker);
    const send = (ev: unknown) => tracker.onEvent({ type: "ev", managerId: id, ev } as HostEvent);
    const rec = { id, cwd: root, mode: "chat" } as ManagerRecord;
    return {
      emitted, tracker, projects, send,
      /** A message is delivered, claude starts on it and does `work`. */
      async turn(uuid: string, text: string, work: () => void) {
        await tracker.beforeTurn(rec, uuid);
        send({ type: "user", uuid, text });
        send({ type: "meta", cwd: root });
        work();
        send({ type: "turn_end" });
        await tracker.settled();
      },
      /** A turn nobody sent a message for (a helper reported). */
      async own(work: () => void) {
        send({ type: "meta", cwd: root });
        await tracker.settled(); // its before-snapshot is done long before the model's first tool
        work();
        send({ type: "turn_end" });
        await tracker.settled();
      },
    };
  }
  const by = (files: { path: string; added: number; removed: number; status: string }[]) => Object.fromEntries(files.map((f) => [f.path, `${f.status} +${f.added} -${f.removed}`]));

  test("a merge in a turn that starts by itself is recorded under the reply, with the files it brought in", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "init");
    const c = chat(root);
    await c.turn("u1", "do it", () => {
      git(root, "worktree", "add", "-q", "-b", "helper", ".claude/worktrees/agent-1");
      put(root, ".claude/worktrees/agent-1/new.txt", "one\ntwo\n");
      git(join(root, ".claude/worktrees/agent-1"), "add", "-A");
      git(join(root, ".claude/worktrees/agent-1"), "commit", "-qm", "work");
    });
    expect(c.emitted.map((e) => e.files)).toEqual([[]]);
    await c.own(() => git(root, "merge", "-q", "--no-ff", "-m", "merge", "helper"));
    expect(c.emitted).toHaveLength(2);
    expect(c.emitted[1]).toMatchObject({ kind: "turn", managerId: "m1", turnId: "u1", state: "done", kept: { merges: 1, commits: 0, messages: 0 } });
    expect(by(c.emitted[1]!.files)).toEqual({ "new.txt": "added +2 -0" });
  });

  test("the reply's total has each file once with its net change", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n2\n3\n", "b.txt": "b\n" });
    const c = chat(root);
    await c.turn("u1", "do it", () => { put(root, "a.txt", "1\n2\n3\n4\n"); put(root, "tmp.txt", "t\n"); put(root, "b.txt", "B\n"); });
    await c.own(() => { put(root, "a.txt", "1\n2\n3\n4\n5\n"); rmSync(join(root, "tmp.txt")); });
    const last = c.emitted.at(-1)!;
    expect(by(last.files)).toEqual({ "a.txt": "modified +1 -0", "tmp.txt": "deleted +0 -1" });
    expect(by(last.reply!.files)).toEqual({ "a.txt": "modified +2 -0", "b.txt": "modified +1 -1" }); // tmp.txt came and went
    expect(last.reply).toMatchObject({ added: 3, removed: 1 });
    expect(c.emitted[0]!.reply).toBeUndefined(); // one entry is its own total
  });

  test("a host note stays in the owner's reply; the owner's next message starts another", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const c = chat(root);
    await c.turn("u1", "do it", () => put(root, "a.txt", "2\n"));
    await c.turn("n1", "[claude-manager] a reminder is due", () => put(root, "b.txt", "b\n"));
    await c.turn("u2", "now this", () => put(root, "c.txt", "c\n"));
    await c.own(() => put(root, "d.txt", "d\n"));
    expect(c.emitted.map((e) => e.turnId)).toEqual(["u1", "u1", "u2", "u2"]);
    expect(by(c.emitted[1]!.reply!.files)).toEqual({ "a.txt": "modified +1 -1", "b.txt": "added +1 -0" });
  });

  test("after a host restart the work still goes to the chat's last reply", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    await chat(root).turn("u1", "do it", () => put(root, "a.txt", "2\n"));
    const again = chat(root);
    await again.own(() => put(root, "b.txt", "b\n"));
    expect(again.emitted.map((e) => e.turnId)).toEqual(["u1"]);
  });

  test("a long helper does not claim what another reply changed meanwhile", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const c = chat(root);
    await c.tracker.beforeTurn({ id: "m1", cwd: root } as ManagerRecord, "u1");
    c.send({ type: "user", uuid: "u1", text: "go" });
    c.send({ type: "task", phase: "started", taskId: "t1" });
    c.send({ type: "turn_end" });
    await c.tracker.settled();
    await c.turn("u2", "other", () => put(root, "other.txt", "o\n"));
    put(root, "helper.txt", "h\n");
    c.send({ type: "task", phase: "notification", taskId: "t1", status: "completed" });
    await c.tracker.settled();
    const worker = c.emitted.at(-1)!;
    expect(worker).toMatchObject({ id: "task:t1", turnId: "u1" });
    expect(by(worker.reply!.files)).toEqual({ "helper.txt": "added +1 -0" });
  });

  test("an undo takes the files back out of the reply's total", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const c = chat(root);
    await c.turn("u1", "do it", () => put(root, "a.txt", "2\n"));
    const { undoEntry } = await import("../src/host/shadow.undo.ts");
    const r = await undoEntry((await c.projects.get(root))!, { entryId: "u1", by: "t" });
    expect(r.entry!.reply).toEqual({ files: [], added: 0, removed: 0 });
  });

  test("messages that went out are counted; a failed one, a search for the words and a reply without any are not", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const c = chat(root);
    const bash = (id: string, command: string, isError = false) => {
      c.send({ type: "message", msgId: id, text: "", toolUses: [{ id, name: "Bash", input: { command } }] });
      c.send({ type: "tool_result", toolUseId: id, isError, preview: "" });
    };
    await c.turn("u1", "do it", () => {
      put(root, "a.txt", "2\n");
      bash("t1", 'cd /x && claude-manager telegram send --text "hi"');
      bash("t2", "claude-manager nodes send box m1 --text x", true);
      bash("t3", 'grep -rn "claude-manager telegram send" src');
    });
    expect(c.emitted[0]!.kept).toEqual({ merges: 0, commits: 0, messages: 1 });
  });
});
