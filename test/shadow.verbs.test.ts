import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { makeProject, put, setup } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";

describe("changes.* verbs", () => {
  const home = useTempHome();

  test("are registered, and list and diff are shutdown-safe", () => {
    for (const v of ["changes.list", "changes.diff", "changes.undo", "changes.mark"] as const) expect(HOST_VERBS).toContain(v);
    expect(SHUTDOWN_SAFE_VERBS.has("changes.list") && SHUTDOWN_SAFE_VERBS.has("changes.diff")).toBe(true);
    expect(SHUTDOWN_SAFE_VERBS.has("changes.undo") || SHUTDOWN_SAFE_VERBS.has("changes.mark")).toBe(false);
  });

  test("400 for bad args", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p");
    const bad = (v: () => Promise<unknown>) => expect(v()).rejects.toMatchObject({ reason: "invalid" });
    await bad(() => call("changes.list", { cwd: "relative/dir" }));
    await bad(() => call("changes.list", { cwd: join(root, "missing") }));
    await bad(() => call("changes.list", { cwd: root, limit: 0 }));
    await bad(() => call("changes.list", { cwd: root, limit: 201 }));
    await bad(() => call("changes.list", { cwd: root, limit: 1.5 }));
    await bad(() => call("changes.list", { cwd: root, before: 5 as never }));
    await bad(() => call("changes.mark", { cwd: root, id: "x", phase: "during" as never }));
    await bad(() => call("changes.mark", { cwd: root, id: "", phase: "before" }));
    await bad(() => call("changes.undo", { cwd: root, entryId: "x", by: "" }));
    await bad(() => call("changes.undo", { cwd: root, entryId: "x", by: "t", force: "yes" as never }));
    await bad(() => call("changes.diff", { cwd: root, entryId: "x", path: "" }));
  });

  test("mark, list (newest first, paged), diff", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "1\n", "bin.dat": "x" });
    expect(await call("changes.list", { cwd: root })).toEqual({ available: true, entries: [], next: null });
    expect(await call("changes.mark", { cwd: root, id: "never", phase: "after" })).toEqual({ tracked: false });
    for (const [i, id] of ["e1", "e2", "e3"].entries()) {
      await call("changes.mark", { cwd: root, id, phase: "before", label: `edit ${id}` });
      put(root, "a.txt", `${i + 2}\n`);
      await Bun.sleep(5); // distinct `at`
      const r = await call("changes.mark", { cwd: root, id, phase: "after" });
      expect(r.entry).toMatchObject({ id, kind: "manual", label: `edit ${id}`, state: "done", added: 1, removed: 1 });
    }
    const first = await call("changes.list", { cwd: root, limit: 2 });
    if (!first.available) throw new Error("expected available");
    expect(first.entries.map((e) => e.id)).toEqual(["e3", "e2"]);
    expect(first.next).toBe(first.entries[1]!.at);
    const second = await call("changes.list", { cwd: root, limit: 2, before: first.next! });
    expect(second).toMatchObject({ available: true, next: null });
    expect(second.available && second.entries.map((e) => e.id)).toEqual(["e1"]);

    expect(await call("changes.diff", { cwd: root, entryId: "e2", path: "a.txt" })).toEqual({ path: "a.txt", status: "modified", before: "2\n", after: "3\n", binary: false, tooLarge: false });
    await expect(call("changes.diff", { cwd: root, entryId: "e2", path: "zzz" })).rejects.toMatchObject({ reason: "not_found" });
    await expect(call("changes.diff", { cwd: root, entryId: "zzz", path: "a.txt" })).rejects.toMatchObject({ reason: "not_found" });
  });

  test("diff caps text at 2 MB and hides binary content", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "big.txt": "a\n", "bin.dat": "text" });
    await call("changes.mark", { cwd: root, id: "e1", phase: "before" });
    put(root, "big.txt", "x".repeat(2 * 1024 * 1024 + 1));
    put(root, "bin.dat", new Uint8Array([0, 1, 2]));
    await call("changes.mark", { cwd: root, id: "e1", phase: "after" });
    expect(await call("changes.diff", { cwd: root, entryId: "e1", path: "big.txt" })).toMatchObject({ before: "a\n", after: null, tooLarge: true });
    expect(await call("changes.diff", { cwd: root, entryId: "e1", path: "bin.dat" })).toMatchObject({ before: null, after: null, binary: true });
  });

  test("an empty entry is not listed; a stale open row reads untracked after a restart", async () => {
    const first = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    await first.call("changes.mark", { cwd: root, id: "quiet", phase: "before" });
    await first.call("changes.mark", { cwd: root, id: "quiet", phase: "after" });
    await first.call("changes.mark", { cwd: root, id: "stuck", phase: "before" });
    const live = await first.call("changes.list", { cwd: root });
    expect(live.available && live.entries.map((e) => `${e.id}:${e.state}`)).toEqual(["stuck:open"]);
    const restarted = setup(home.home); // same store, new process: nothing is live any more
    const after = await restarted.call("changes.list", { cwd: root });
    expect(after.available && after.entries.map((e) => `${e.id}:${e.state}`)).toEqual(["stuck:untracked"]);
  });
});
