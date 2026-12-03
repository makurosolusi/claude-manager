import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { makeWorkspaceModule } from "../src/server/workspace.api.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import type { HostCaller } from "../src/server/workspace.http.ts";
import { BASE, makeProject, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A host caller that records the marks and answers like a live host (or like a dead one). */
function recorder(mode: "ok" | "down" | "refuse" = "ok") {
  const calls: { phase: string; id: string; cwd: string }[] = [];
  const call: HostCaller = async (req: HostCall) => {
    if (req.verb !== "changes.mark") throw new Error(`unexpected verb ${req.verb}`);
    if (mode === "down") throw new HostDownError("host is not running");
    if (mode === "refuse") throw new Error("boom");
    calls.push({ phase: req.args.phase, id: req.args.id, cwd: req.args.cwd });
    return { tracked: true };
  };
  return { calls, call };
}

const q = (cwd: string, extra: Record<string, string> = {}) => `?${new URLSearchParams({ root: cwd, ...extra })}`;
const getHeaders = { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" };
const get = (mod: ApiModule, db: never, path: string, headers: Record<string, string> = getHeaders, session = RW) => {
  const url = new URL(`${BASE}${path}`);
  return Promise.resolve(mod.read(db, url, new Request(url, { headers }), session, PORT)) as Promise<Response>;
};
const send = (mod: ApiModule, db: never, method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const url = new URL(`${BASE}${path}`);
  return mod.write(new Request(url, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), db, url.pathname, RW, PORT);
};

describe("GET gate", () => {
  test("no token, a wrong token, cross-site and read-only are all 403; same-origin and absent Fetch Metadata pass", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(recorder().call);
    const path = `/api/workspace/files/tree${q(cwd)}`;
    expect((await get(mod, db as never, path, {})).status).toBe(403);
    expect((await get(mod, db as never, path, { "x-cm-token": "x".repeat(64) })).status).toBe(403);
    expect((await get(mod, db as never, path, { ...getHeaders, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(mod, db as never, path, getHeaders, RO)).status).toBe(403);
    expect((await get(mod, db as never, path, { "x-cm-token": TOKEN })).status).toBe(200);
    expect((await get(mod, db as never, path)).status).toBe(200);
    expect(mod.read(db as never, new URL(`${BASE}${path}`))).toBeInstanceOf(Response); // no request context: refused, not crashed
    expect(((await mod.read(db as never, new URL(`${BASE}${path}`))) as Response).status).toBe(403);
  });

  test("an unknown root is 404 and a path attack is 400", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(recorder().call);
    expect((await get(mod, db as never, `/api/workspace/files/tree${q("/nowhere")}`)).status).toBe(404);
    expect((await get(mod, db as never, `/api/workspace/files/text${q(cwd, { path: "../x" })}`)).status).toBe(400);
    expect((await get(mod, db as never, `/api/workspace/files/tree${q(cwd, { dir: "/etc" })}`)).status).toBe(400);
  });
});

describe("GET /files/raw", () => {
  test("png goes out inline by sniffing; svg, html and a png-named text file are attachments; always nosniff, sandbox, no-store", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(recorder().call);
    writeFileSync(join(cwd, "pic.png"), PNG);
    writeFileSync(join(cwd, "disguised.png"), "<svg onload=alert(1)>");
    writeFileSync(join(cwd, "x.svg"), "<svg onload=alert(1)>");
    writeFileSync(join(cwd, "it's (a) page.html"), "<script>1</script>");
    const png = await get(mod, db as never, `/api/workspace/files/raw${q(cwd, { path: "pic.png" })}`);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("content-disposition")).toBeNull();
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(PNG);
    for (const [name, disp] of [["x.svg", "x.svg"], ["disguised.png", "disguised.png"], ["it's (a) page.html", "it%27s%20%28a%29%20page.html"]] as const) {
      const res = await get(mod, db as never, `/api/workspace/files/raw${q(cwd, { path: name })}`);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''${disp}`);
    }
    expect(png.headers.get("x-content-type-options")).toBe("nosniff");
    expect(png.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(png.headers.get("cache-control")).toBe("no-store");
  });
});

describe("GET /files/text and PUT", () => {
  test("reads with an ETag header; PUT needs If-Match; a stale one is 409 with the current etag; * overwrites", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const { call } = recorder();
    const mod = makeFilesModule(call);
    writeFileSync(join(cwd, "a.txt"), "one");
    const read = await get(mod, db as never, `/api/workspace/files/text${q(cwd, { path: "a.txt" })}`);
    const { etag, text } = (await read.json()) as { etag: string; text: string };
    expect([text, read.headers.get("etag")]).toEqual(["one", `"${etag}"`]);
    const put = `/api/workspace/files/text${q(cwd, { path: "a.txt" })}`;
    expect((await send(mod, db as never, "PUT", put, { text: "x" })).status).toBe(400); // no If-Match
    const saved = await send(mod, db as never, "PUT", put, { text: "two" }, { "if-match": `"${etag}"` });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ path: "a.txt", size: 3, tracked: true });
    const stale = await send(mod, db as never, "PUT", put, { text: "three" }, { "if-match": etag });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "changed-since", etag: expect.any(String) });
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("two");
    expect((await send(mod, db as never, "PUT", put, { text: "three" }, { "if-match": "*" })).status).toBe(200);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("three");
    expect((await send(mod, db as never, "PUT", `/api/workspace/files/text${q(cwd, { path: "n.txt" })}`, { text: "x" }, { "if-match": etag })).status).toBe(404);
  });

  test("a write is refused without the origin or token, and over the 4 MB body cap", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(recorder().call);
    const put = `/api/workspace/files/text${q(cwd, { path: "a.txt" })}`;
    expect((await send(mod, db as never, "PUT", put, { text: "x" }, { origin: "http://evil.example", "if-match": "*" })).status).toBe(403);
    expect((await send(mod, db as never, "PUT", put, { text: "x" }, { "x-cm-token": "", "if-match": "*" })).status).toBe(403);
    expect((await send(mod, db as never, "PUT", put, { text: "x".repeat(4 * 1024 * 1024 + 1) }, { "if-match": "*" })).status).toBe(413);
    expect(existsSync(join(cwd, "a.txt"))).toBe(false);
  });
});

describe("marks", () => {
  test("run before, then after, with one id, the real root and on a failed write too", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const rec = recorder();
    const mod = makeFilesModule(rec.call);
    const ok = await send(mod, db as never, "POST", `/api/workspace/files/ops${q(cwd)}`, { op: "mkdir", path: "d" });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ path: "d", tracked: true });
    expect(rec.calls.map((c) => c.phase)).toEqual(["before", "after"]);
    expect(rec.calls[0]!.id).toBe(rec.calls[1]!.id);
    expect(rec.calls[0]!.cwd).toBe(realpathSync(cwd));
    const dup = await send(mod, db as never, "POST", `/api/workspace/files/ops${q(cwd)}`, { op: "mkdir", path: "d" });
    expect([dup.status, ((await dup.json()) as { code: string }).code]).toEqual([409, "exists"]);
    expect(rec.calls.map((c) => c.phase)).toEqual(["before", "after", "before", "after"]); // the failure still closed its mark
  });

  test("host down or refusing: the write still succeeds and says tracked:false", async () => {
    const { db, cwd } = makeProject(ctx.home);
    for (const mode of ["down", "refuse"] as const) {
      const mod = makeFilesModule(recorder(mode).call);
      writeFileSync(join(cwd, "a.txt"), "one");
      const res = await send(mod, db as never, "PUT", `/api/workspace/files/text${q(cwd, { path: "a.txt" })}`, { text: mode }, { "if-match": "*" });
      expect([res.status, ((await res.json()) as { tracked: boolean }).tracked]).toEqual([200, false]);
      expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe(mode);
    }
  });

  test("an upload is bracketed by marks and reports tracked", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const rec = recorder();
    const mod = makeWorkspaceModule(rec.call);
    const url = new URL(`${BASE}/api/workspace/upload${q(cwd, { name: "u.txt" })}`);
    const res = await mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/octet-stream" }, body: "hi" }), db as never, url.pathname, RW, PORT);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ path: "uploads/u.txt", tracked: true });
    expect(rec.calls.map((c) => c.phase)).toEqual(["before", "after"]);
    const down = makeWorkspaceModule(recorder("down").call);
    const again = await down.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/octet-stream" }, body: "hi" }), db as never, url.pathname, RW, PORT);
    expect([again.status, ((await again.json()) as { tracked: boolean }).tracked]).toEqual([201, false]);
  });
});

describe("POST /files/ops", () => {
  test("rename and delete: delete without confirm is 409 with the count, bad bodies are 400", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(recorder().call);
    const ops = `/api/workspace/files/ops${q(cwd)}`;
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d/f.txt"), "x");
    const renamed = await send(mod, db as never, "POST", ops, { op: "rename", from: "d/f.txt", to: "d/g.txt" });
    expect([renamed.status, await renamed.json()]).toEqual([200, { path: "d/g.txt", tracked: true }]);
    const ask = await send(mod, db as never, "POST", ops, { op: "delete", path: "d" });
    expect([ask.status, await ask.json()]).toEqual([409, { error: expect.any(String), code: "confirm", count: 2 }]);
    expect((await send(mod, db as never, "POST", ops, { op: "delete", path: "d", confirm: true })).status).toBe(200);
    expect(existsSync(join(cwd, "d"))).toBe(false);
    expect((await send(mod, db as never, "POST", ops, { op: "explode", path: "d" })).status).toBe(400);
    expect((await send(mod, db as never, "POST", ops, { op: "mkdir", path: 5 })).status).toBe(400);
    expect((await send(mod, db as never, "POST", ops, { op: "create", path: ".git/x" })).status).toBe(400);
  });
});
