import { describe, expect, test } from "bun:test";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { DELETED_NOTE, describeSaveFailure, saveReducer, type SaveAction, type SaveState } from "../src/web/lib/workspace.autosave.ts";
import { badgeOf, clearClaude, enterRoot, publishSave, setClaudeFrom } from "../src/web/lib/workspace.badges.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { watchFs, type FsFrame } from "../src/web/lib/workspace.fs.ts";

const run = (start: SaveState, ...a: SaveAction[]) => a.reduce(saveReducer, start);

describe("save reducer", () => {
  test("typing makes it unsaved, undoing back to the saved text makes it saved", () => {
    expect(run("saved", { type: "edit", dirty: true })).toBe("unsaved");
    expect(run("unsaved", { type: "edit", dirty: false })).toBe("saved");
    expect(run("error", { type: "edit", dirty: true })).toBe("unsaved");
  });
  test("a save goes unsaved -> saving -> saved, or back to unsaved when typed meanwhile", () => {
    expect(run("unsaved", { type: "saveStart" }, { type: "saved", dirty: false })).toBe("saved");
    expect(run("unsaved", { type: "saveStart" }, { type: "edit", dirty: true }, { type: "saved", dirty: true })).toBe("unsaved");
    expect(run("saved", { type: "saveStart" })).toBe("saved");
  });
  test("a 409 means conflict and autosave cannot start again", () => {
    const c = run("unsaved", { type: "saveStart" }, { type: "conflict" });
    expect(c).toBe("conflict");
    expect(run(c, { type: "edit", dirty: true }, { type: "saveStart" })).toBe("conflict");
  });
  test("a conflict ends only by the owner's choice", () => {
    expect(run("conflict", { type: "resolved", dirty: false })).toBe("saved");
    expect(run("conflict", { type: "resolved", dirty: true })).toBe("unsaved");
    expect(run("saved", { type: "resolved", dirty: true })).toBe("saved");
  });
  test("a failed save is an error and a later edit retries", () => {
    expect(run("unsaved", { type: "saveStart" }, { type: "failed" })).toBe("error");
    expect(run("error", { type: "saveStart" })).toBe("saving");
  });
  test("a file event leaves a clean editor alone but turns a dirty one into a conflict", () => {
    expect(run("saved", { type: "external" })).toBe("saved");
    for (const s of ["unsaved", "saving", "error"] as const) expect(run(s, { type: "external" })).toBe("conflict");
  });
});

describe("fs watch", () => {
  function fake() {
    const sent: string[] = [];
    let emit: (f: FsFrame) => void = () => {};
    const socket = { on: (_: string, cb: (f: FsFrame) => void) => { emit = cb; return () => {}; }, fsSubscribe: (r: string) => sent.push(`sub ${r}`), fsUnsubscribe: (r: string) => sent.push(`unsub ${r}`) };
    return { sent, socket: socket as never, emit: (f: FsFrame) => emit(f) };
  }
  test("listeners share one subscription, get their root's paths and overflow as null", () => {
    const f = fake();
    const got: (readonly string[] | null)[] = [];
    const a = watchFs(f.socket, "r1", (p) => got.push(p));
    const b = watchFs(f.socket, "r1", () => {});
    expect(f.sent).toEqual(["sub r1"]);
    f.emit({ root: "r1", paths: ["a.ts"] });
    f.emit({ root: "other", paths: ["x"] });
    f.emit({ root: "r1", overflow: true });
    expect(got).toEqual([["a.ts"], null]);
    a();
    expect(f.sent).toEqual(["sub r1"]);
    b();
    expect(f.sent).toEqual(["sub r1", "unsub r1"]);
  });
});

const entry = (id: string, kind: ChangeEntry["kind"], at: string, ...files: string[]): ChangeEntry => ({ id, kind, managerId: null, turnId: null, at, state: "done", added: 0, removed: 0, files: files.map((path) => ({ path, status: "modified", added: 0, removed: 0, binary: false })) });

describe("badges", () => {
  test("save state shows by urgency and clears when saved", () => {
    enterRoot("rb");
    publishSave("rb", "a.ts", "unsaved");
    expect(badgeOf("a.ts")).toBe("unsaved");
    publishSave("rb", "a.ts", "conflict");
    expect(badgeOf("a.ts")).toBe("conflict");
    publishSave("rb", "a.ts", "saved");
    expect(badgeOf("a.ts")).toBeNull();
  });
  test("Claude marks the newest turn or worker entry, not manual saves, and clears on open", () => {
    enterRoot("rc");
    setClaudeFrom("rc", [entry("m", "manual", "3", "me.ts"), entry("t2", "turn", "2", "new.ts"), entry("t1", "turn", "1", "old.ts")]);
    expect(badgeOf("new.ts")).toBe("claude");
    expect(badgeOf("old.ts")).toBeNull();
    expect(badgeOf("me.ts")).toBeNull();
    clearClaude("rc", "new.ts");
    expect(badgeOf("new.ts")).toBeNull();
    setClaudeFrom("rc", [entry("t2", "turn", "2", "new.ts")]);
    expect(badgeOf("new.ts")).toBeNull();
  });
});

describe("deleted file and stale roots", () => {
  test("a 404 on save says the file was deleted, and a retry from error is allowed", () => {
    const why = describeSaveFailure(new FilesError("PUT", "/x", 404, "not found"));
    expect(why).toEqual({ deleted: true, message: DELETED_NOTE });
    expect(describeSaveFailure(new FilesError("PUT", "/x", 500, "boom")).deleted).toBe(false);
    expect(run("unsaved", { type: "saveStart" }, { type: "failed" }, { type: "saveStart" })).toBe("saving");
  });
  test("a closing editor of the old project cannot reset the store", () => {
    enterRoot("new");
    publishSave("new", "n.ts", "unsaved");
    publishSave("old", "o.ts", "saved");
    clearClaude("old", "o.ts");
    expect(badgeOf("n.ts")).toBe("unsaved");
  });
});
