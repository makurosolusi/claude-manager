import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostCaller } from "../src/server/workspace.http.ts";
import { makeWorkspaceModule } from "../src/server/workspace.api.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { uploadQuery } from "../src/web/lib/workspace.attach.ts";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The Files panel's actions end to end through the real routes, each request built as the page builds it
// (workspace.attach.ts uploadQuery, workspace.files.ts fileOp / mintDownload), against a temp project (T-870).

const ctx = useTempHome();
const call: HostCaller = async () => ({ tracked: true });
const files = makeFilesModule(call);
const workspace = makeWorkspaceModule(call);
const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };

async function op(db: never, cwd: string, body: unknown): Promise<{ status: number; path: string }> {
  const url = new URL(`${BASE}/api/workspace/files/ops?${new URLSearchParams({ root: cwd })}`);
  const res = await files.write(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }), db, url.pathname, RW, PORT);
  return { status: res.status, path: ((await res.json()) as { path: string }).path };
}
async function upload(db: never, cwd: string, dir: string | undefined, name: string, text: string): Promise<{ status: number; path: string }> {
  const url = new URL(`${BASE}/api/workspace/upload?${uploadQuery(dir === undefined ? { rootId: cwd } : { rootId: cwd, dir }, name)}`);
  const res = await workspace.write(new Request(url, { method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: text }), db, url.pathname, RW, PORT);
  return { status: res.status, path: ((await res.json()) as { path: string }).path };
}

describe("Files panel upload (drop or picker)", () => {
  test("a drop on the project root lands in the root, not in uploads/", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const r = await upload(db as never, cwd, "", "dropped.txt", "hi");
    expect(r).toEqual({ status: 201, path: "dropped.txt" });
    expect(readFileSync(join(cwd, "dropped.txt"), "utf8")).toBe("hi");
    expect(existsSync(join(cwd, "uploads"))).toBe(false);
  });

  test("a drop on a folder lands in that folder; a taken name gets (1) and the answer says so", async () => {
    const { db, cwd } = makeProject(ctx.home);
    mkdirSync(join(cwd, "docs"));
    expect(await upload(db as never, cwd, "docs", "a.txt", "1")).toEqual({ status: 201, path: "docs/a.txt" });
    expect(await upload(db as never, cwd, "docs", "a.txt", "2")).toEqual({ status: 201, path: "docs/a (1).txt" });
    expect(readFileSync(join(cwd, "docs/a (1).txt"), "utf8")).toBe("2");
  });

  test("the composer's attachment (no dir) still goes under uploads/", async () => {
    const { db, cwd } = makeProject(ctx.home);
    expect(await upload(db as never, cwd, undefined, "note.txt", "x")).toEqual({ status: 201, path: "uploads/note.txt" });
  });
});

describe("Files panel menu actions", () => {
  test("new file, new folder, rename, paste, duplicate and delete each change the disk", async () => {
    const { db, cwd } = makeProject(ctx.home);
    expect(await op(db as never, cwd, { op: "create", path: "new.txt", text: "" })).toEqual({ status: 201, path: "new.txt" });
    expect(await op(db as never, cwd, { op: "mkdir", path: "newdir" })).toEqual({ status: 201, path: "newdir" });
    expect(await op(db as never, cwd, { op: "create", path: "newdir/inner.txt", text: "" })).toEqual({ status: 201, path: "newdir/inner.txt" });
    expect(await op(db as never, cwd, { op: "rename", from: "new.txt", to: "renamed.txt" })).toEqual({ status: 200, path: "renamed.txt" });
    expect(await op(db as never, cwd, { op: "copy", from: "renamed.txt", dir: "newdir" })).toEqual({ status: 201, path: "newdir/renamed.txt" });
    expect(await op(db as never, cwd, { op: "copy", from: "renamed.txt", dir: "" })).toEqual({ status: 201, path: "renamed copy.txt" });
    writeFileSync(join(cwd, "gone.txt"), "x");
    expect(await op(db as never, cwd, { op: "delete", path: "gone.txt", confirm: true })).toEqual({ status: 200, path: "gone.txt" });
    const onDisk = (p: string) => existsSync(join(cwd, p));
    expect(["newdir/inner.txt", "renamed.txt", "newdir/renamed.txt", "renamed copy.txt"].every(onDisk)).toBe(true);
    expect(["new.txt", "gone.txt"].some(onDisk)).toBe(false);
  });

  test("an existing name is refused, never reported as created", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "a.txt"), "keep");
    expect((await op(db as never, cwd, { op: "create", path: "a.txt", text: "" })).status).toBe(409);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("keep");
  });

  test("download mints a link that serves the file's bytes", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "d.txt"), "bytes");
    const url = new URL(`${BASE}/api/workspace/files/dl?${new URLSearchParams({ root: cwd })}`);
    const minted = await files.write(new Request(url, { method: "POST", headers, body: JSON.stringify({ path: "d.txt" }) }), db as never, url.pathname, RW, PORT);
    const link = (await minted.json()) as { url: string };
    const got = (await files.read(db as never, new URL(`${BASE}${link.url}`), new Request(`${BASE}${link.url}`), RW, PORT)) as Response;
    expect(got.status).toBe(200);
    expect(await got.text()).toBe("bytes");
  });
});
