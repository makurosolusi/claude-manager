import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fileOp, FilesError, listDir, readText, saveText, whyFailed } from "../src/web/lib/workspace.files.ts";
import { getDiff, listChanges, undoChange } from "../src/web/lib/workspace.changes.ts";

// test-only: a fake fetch that records every request and answers from a queue.
interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }
const real = globalThis.fetch;
let seen: Seen[] = [];
let answers: Response[] = [];
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  seen = [];
  answers = [];
  resetSession();
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/session") return reply({ write: true, token: "tok-1" });
    seen.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body as string | undefined });
    return answers.shift() ?? reply({});
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = real; });

describe("workspace files client", () => {
  test("GETs send the session token and the root, with the folder and cursor encoded", async () => {
    answers.push(reply({ dir: "a b", items: [], next: null }));
    await listDir("proj1", "a b/ü", "c1");
    const s = seen[0]!;
    expect(s.method).toBe("GET");
    expect(s.headers["X-CM-Token"]).toBe("tok-1");
    expect(s.url).toBe("/api/workspace/files/tree?root=proj1&dir=a+b%2F%C3%BC&cursor=c1");
  });

  test("the root folder is an empty dir and sends no cursor", async () => {
    answers.push(reply({ dir: "", items: [], next: null }));
    await listDir("proj1", "");
    expect(seen[0]!.url).toBe("/api/workspace/files/tree?root=proj1");
  });

  test("saveText puts the text with If-Match, and * overwrites", async () => {
    answers.push(reply({ path: "a.ts", etag: "e2", size: 3, tracked: false }), reply({ path: "a.ts", etag: "e3", size: 3, tracked: true }));
    const r = await saveText("proj1", "a.ts", "abc", "e1");
    expect(r.tracked).toBe(false);
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.headers["If-Match"]).toBe("e1");
    expect(JSON.parse(seen[0]!.body!)).toEqual({ text: "abc" });
    await saveText("proj1", "a.ts", "abc", "*");
    expect(seen[1]!.headers["If-Match"]).toBe("*");
  });

  test("a 409 changed-since carries its status, code and the current etag", async () => {
    answers.push(reply({ error: "This file changed", code: "changed-since", etag: "cur" }, 409));
    const e = await saveText("proj1", "a.ts", "x", "old").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FilesError);
    expect((e as FilesError).status).toBe(409);
    expect((e as FilesError).code).toBe("changed-since");
    expect((e as FilesError).body.etag).toBe("cur");
  });

  test("binary and too-large files arrive as 415 and 413 with their codes", async () => {
    answers.push(reply({ error: "binary", code: "binary" }, 415), reply({ error: "big", code: "too-large" }, 413));
    expect(((await readText("proj1", "a.bin").catch((x: unknown) => x)) as FilesError).code).toBe("binary");
    expect(((await readText("proj1", "big.txt").catch((x: unknown) => x)) as FilesError).status).toBe(413);
  });

  test("ops post the operation as JSON; a 409 exists keeps its code", async () => {
    answers.push(reply({ path: "a/b", tracked: true }), reply({ error: "exists", code: "exists" }, 409));
    await fileOp("proj1", { op: "rename", from: "a", to: "a/b" });
    expect(seen[0]!.method).toBe("POST");
    expect(JSON.parse(seen[0]!.body!)).toEqual({ op: "rename", from: "a", to: "a/b" });
    expect(((await fileOp("proj1", { op: "create", path: "a/b" }).catch((x: unknown) => x)) as FilesError).code).toBe("exists");
  });

  test("a 403 about the token refetches the session and retries once", async () => {
    answers.push(reply({ error: "invalid token" }, 403), reply({ dir: "", items: [], next: null }));
    const r = await listDir("proj1", "");
    expect(r.items).toEqual([]);
    expect(seen).toHaveLength(2);
  });

  test("a host-down GET (200 with hostDown) and a 503 both become code host-down", async () => {
    answers.push(reply({ hostDown: true, error: "Claude is off" }), reply({ error: "down" }, 503));
    expect(((await listChanges("proj1").catch((x: unknown) => x)) as FilesError).code).toBe("host-down");
    expect(((await listChanges("proj1").catch((x: unknown) => x)) as FilesError).code).toBe("host-down");
  });

  test("a network failure reads as the dashboard not answering", async () => {
    globalThis.fetch = (async (url: string) => { if (url === "/api/session") return reply({ write: true, token: "t" }); throw new TypeError("offline"); }) as unknown as typeof fetch;
    const e = await listDir("proj1", "").catch((x: unknown) => x);
    expect(whyFailed(e)).toBe("The dashboard did not answer");
  });
});

describe("workspace changes client", () => {
  test("list, diff and undo hit the changes routes with the entry, path and force", async () => {
    answers.push(reply({ available: true, entries: [], next: null }), reply({ path: "a", status: "added", before: null, after: "x", binary: false, tooLarge: false }), reply({ undone: ["a"], conflicts: [], entry: null }));
    await listChanges("proj1", "2026-01-01T00:00:00Z");
    await getDiff("proj1", "u1", "src/a.ts");
    await undoChange("proj1", { entryId: "u1", path: "src/a.ts", force: true });
    expect(seen[0]!.url).toBe("/api/workspace/changes?root=proj1&before=2026-01-01T00%3A00%3A00Z");
    expect(seen[1]!.url).toBe("/api/workspace/changes/diff?root=proj1&entry=u1&path=src%2Fa.ts");
    expect(seen[2]!.method).toBe("POST");
    expect(JSON.parse(seen[2]!.body!)).toEqual({ entryId: "u1", path: "src/a.ts", force: true });
  });

  test("a 409 changed-since from undo lists the conflicts", async () => {
    answers.push(reply({ error: "changed since", code: "changed-since", conflicts: ["a.ts"] }, 409));
    const e = (await undoChange("proj1", { entryId: "u1" }).catch((x: unknown) => x)) as FilesError;
    expect(e.code).toBe("changed-since");
    expect(e.body.conflicts).toEqual(["a.ts"]);
  });
});
