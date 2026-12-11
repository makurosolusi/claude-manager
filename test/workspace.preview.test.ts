import { addHostLabel } from "../src/nodes/remotes.names.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createPreviewRegistry } from "../src/server/workspace.preview.ts";
import { MAX_PROXY_BODY_BYTES } from "../src/server/workspace.preview.proxy.ts";
import { CLIENT_PATH, injectClient } from "../src/server/workspace.preview.client.ts";
import { makePreviewModule } from "../src/server/workspace.preview.api.ts";
import { BASE, makeProject, PORT, RO, RW, TOKEN, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const regs: ReturnType<typeof createPreviewRegistry>[] = [];
const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => {
  regs.splice(0).forEach((r) => r.stopAll());
  servers.splice(0).forEach((s) => s.stop(true));
});
const newReg = (bind?: string) => (regs.push(createPreviewRegistry(bind)), regs.at(-1)!);
const url = (port: number, path = "/") => `http://127.0.0.1:${port}${path}`;
const proj = (files: Record<string, string>) => {
  const { cwd, db } = makeProject(ctx.home);
  const root = realpathSync(cwd);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return { root, cwd, db };
};

/** A fake dev server: gzip HTML with framing headers, a Vite-like client and an HMR socket that checks ?token and echoes. */
function fakeVite() {
  const seen: { host: string | null; origin: string | null; wsUrl?: string; protocol?: string | null; wsHost?: string | null }[] = [];
  const s = Bun.serve<{ proto: string | null }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const u = new URL(req.url);
      if (req.headers.get("upgrade") === "websocket") {
        seen.push({ host: req.headers.get("host"), origin: req.headers.get("origin"), wsUrl: u.pathname + u.search, protocol: req.headers.get("sec-websocket-protocol") });
        if (u.searchParams.get("token") !== "abc") return new Response("bad token", { status: 403 });
        return srv.upgrade(req, { data: { proto: "vite-hmr" }, headers: { "sec-websocket-protocol": "vite-hmr" } }) ? undefined : new Response("no", { status: 500 });
      }
      seen.push({ host: req.headers.get("host"), origin: req.headers.get("origin") });
      if (u.pathname === "/@vite/client") return new Response("// vite client", { headers: { "content-type": "text/javascript" } });
      if (u.pathname === "/go") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${srv.port}/landing` } });
      const html = "<!doctype html><html><head><title>x</title></head><body>hi</body></html>";
      return new Response(gzipSync(html), { headers: { "content-type": "text/html", "content-encoding": "gzip", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; frame-ancestors 'none'" } });
    },
    websocket: { message: (ws, m) => void ws.send(m), open() {} },
  });
  servers.push(s);
  return { port: s.port!, seen };
}
const wsOpen = (u: string, protocols?: string[]) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(u, protocols);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws failed"));
  });

describe("static preview", () => {
  test("serves files, injects the client into HTML, refuses ../ and .git", async () => {
    const { root } = proj({ "index.html": "<html><head></head><body>hello</body></html>", "app.js": "1", "sub/index.html": "<p>sub</p>", ".git/config": "secret", "../outside.txt": "no" });
    const info = newReg().start(root, { kind: "static" });
    expect(info).toMatchObject({ kind: "static", target: null, state: "up", hmr: false });
    const page = await (await fetch(url(info.port))).text();
    expect(page).toContain(`<head><script src="${CLIENT_PATH}"></script></head>`);
    expect(await (await fetch(url(info.port, "/app.js"))).text()).toBe("1");
    expect(await (await fetch(url(info.port, "/sub"), { redirect: "manual" })).headers.get("location")).toBe("/sub/");
    expect(await (await fetch(url(info.port, "/sub/"))).text()).toContain(CLIENT_PATH);
    expect((await fetch(url(info.port, "/.git/config"))).status).toBe(404);
    expect((await fetch(url(info.port, "/..%2foutside.txt"))).status).toBe(403);
    expect((await fetch(url(info.port, "/missing"))).status).toBe(404);
    expect((await fetch(url(info.port, "/app.js"), { method: "POST" })).status).toBe(405);
    expect(await (await fetch(url(info.port, CLIENT_PATH))).text()).toContain('"preview"');
  });

  test("a project without a top index.html opens the detected entry", async () => {
    const { root } = proj({ "dist/index.html": "<p>built</p>" });
    const info = newReg().start(root, { kind: "static" });
    expect((await fetch(url(info.port), { redirect: "manual" })).headers.get("location")).toBe("/dist/index.html");
  });

  test("start is idempotent and a write sends a reload over SSE", async () => {
    const { root } = proj({ "index.html": "<p>v1</p>" });
    const reg = newReg();
    const a = reg.start(root, { kind: "static" });
    expect(reg.start(root, { kind: "static" }).id).toBe(a.id);
    const res = await fetch(url(a.port, "/__cm/events"));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    await reader.read(); // the hello comment
    await Bun.sleep(100); // let fs.watch settle before the write
    writeFileSync(join(root, "index.html"), "<p>v2</p>");
    const chunk = await Promise.race([reader.read(), Bun.sleep(4000).then(() => ({ value: undefined }))]);
    expect(new TextDecoder().decode(chunk.value)).toContain("event: reload");
    await reader.cancel();
  });

  test("close frees the port", async () => {
    const { root } = proj({ "index.html": "x" });
    const reg = newReg();
    const info = reg.start(root, { kind: "static" });
    expect(reg.close(info.id, "/other")).toBe(false);
    expect(reg.close(info.id, root)).toBe(true);
    await expect(fetch(url(info.port))).rejects.toBeDefined();
    expect(await reg.list(root)).toEqual([]);
  });
});

describe("dev-server proxy", () => {
  test("gzip HTML is injected and framing headers are dropped, Host and Origin go to the target", async () => {
    const t = fakeVite();
    const { root } = proj({});
    const info = newReg().start(root, { kind: "port", port: t.port });
    const res = await fetch(url(info.port, "/page"), { headers: { origin: `http://127.0.0.1:${info.port}` } });
    const body = await res.text();
    expect(body).toContain(`<head><script src="${CLIENT_PATH}"></script><title>`);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(t.seen.at(-1)).toMatchObject({ host: `127.0.0.1:${t.port}`, origin: `http://127.0.0.1:${t.port}` });
    const r = await fetch(url(info.port, "/go"), { redirect: "manual" });
    expect(r.headers.get("location")).toBe("/landing");
  });

  test("a Vite request marks the preview as hot-reloading; down state when nothing listens", async () => {
    const t = fakeVite();
    const { root } = proj({});
    const reg = newReg();
    const info = reg.start(root, { kind: "port", port: t.port });
    expect(info.hmr).toBe(false);
    expect(await (await fetch(url(info.port, "/@vite/client"))).text()).toBe("// vite client");
    expect((await reg.list(root))[0]).toMatchObject({ hmr: true, state: "up" });
    servers.splice(0).forEach((s) => s.stop(true));
    expect((await reg.list(root))[0]!.state).toBe("down");
    expect((await fetch(url(info.port, "/x"))).status).toBe(502);
  });

  test("a package.json with vite sets hmr at once", async () => {
    const t = fakeVite();
    const { root } = proj({ "package.json": JSON.stringify({ scripts: { dev: "vite" } }) });
    expect(newReg().start(root, { kind: "port", port: t.port }).hmr).toBe(true);
  });

  test("WebSocket echo keeps the subprotocol, the ?token query and rewrites Origin", async () => {
    const t = fakeVite();
    const { root } = proj({});
    const info = newReg().start(root, { kind: "port", port: t.port });
    const ws = await wsOpen(`ws://127.0.0.1:${info.port}/?token=abc`, ["vite-hmr"]);
    expect(ws.protocol).toBe("vite-hmr");
    const echoed = new Promise<string>((r) => (ws.onmessage = (e) => r(String(e.data))));
    ws.send("ping");
    expect(await echoed).toBe("ping");
    ws.close();
    expect(t.seen.find((s) => s.wsUrl)).toMatchObject({ wsUrl: "/?token=abc", protocol: "vite-hmr", origin: `http://127.0.0.1:${t.port}` });
    await expect(wsOpen(`ws://127.0.0.1:${info.port}/?token=bad`, ["vite-hmr"])).rejects.toBeDefined();
  });

  test("a proxied preview with hmr off still reloads on file writes", async () => {
    const t = fakeVite();
    const { root } = proj({ "a.txt": "1" });
    const info = newReg().start(root, { kind: "port", port: t.port });
    const reader = (await fetch(url(info.port, "/__cm/events"))).body!.getReader();
    await reader.read();
    await Bun.sleep(100);
    writeFileSync(join(root, "a.txt"), "2");
    const chunk = await Promise.race([reader.read(), Bun.sleep(4000).then(() => ({ value: undefined }))]);
    expect(new TextDecoder().decode(chunk.value)).toContain("reload");
    await reader.cancel();
  });
});

describe("access on the preview listener", () => {
  test("an unknown Host gets 403, also on a LAN bind; dashboard cookie and token are not auth", async () => {
    const { root } = proj({ "index.html": "<p>x</p>" });
    for (const bind of ["127.0.0.1", "0.0.0.0"]) {
      const info = newReg(bind).start(root, { kind: "static" });
      expect((await fetch(url(info.port), { headers: { host: "evil.example" } })).status).toBe(403);
      const withAuth = await fetch(url(info.port, "/api/workspace/files/text?path=index.html"), { headers: { cookie: `cm_token=${TOKEN}; cm_device=x`, "x-cm-token": TOKEN } });
      expect(withAuth.status).toBe(404); // a file lookup, not a dashboard route
      expect(await withAuth.text()).not.toContain(TOKEN);
      expect((await fetch(url(info.port, "/api/managers"))).status).toBe(404);
    }
  });
});

describe("cross-site protection", () => {
  test("a foreign Origin or cross-site fetch gets 403 on HTTP and WebSocket; same origin and the dashboard pass", async () => {
    const t = fakeVite();
    const { root } = proj({ "index.html": "<p>x</p>" });
    const reg = newReg();
    const info = reg.start(root, { kind: "port", port: t.port }, 5999);
    const post = (origin: string | null, extra: Record<string, string> = {}) => fetch(url(info.port, "/api"), { method: "POST", headers: { ...(origin ? { origin } : {}), ...extra } });
    const before = t.seen.length;
    expect((await post("http://evil.com")).status).toBe(403);
    expect((await post(null, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(t.seen.length).toBe(before); // never reached the dev server
    expect((await post(`http://127.0.0.1:${info.port}`)).status).toBe(200);
    expect((await post("http://localhost:5999")).status).toBe(200);
    expect((await post(null)).status).toBe(200);
    const evil = new WebSocket(`ws://127.0.0.1:${info.port}/?token=abc`, { headers: { origin: "http://evil.com" } } as unknown as string[]);
    await expect(new Promise((r, j) => ((evil.onopen = r), (evil.onerror = () => j(new Error("refused")))))).rejects.toBeDefined();
    const ok = await wsOpen(`ws://127.0.0.1:${info.port}/?token=abc`, ["vite-hmr"]);
    ok.close();
  });

  test("through an ssh tunnel (localhost on another port, loopback peer) the preview answers; foreign host, proxy header and mismatched Origin are refused", async () => {
    const t = fakeVite();
    const { root } = proj({ "index.html": "<p>x</p>" });
    const info = newReg().start(root, { kind: "port", port: t.port });
    const H = "localhost:5858"; // test-only: the laptop's end of the tunnel
    const post = (headers: Record<string, string>) => fetch(url(info.port, "/api"), { method: "POST", headers });
    expect((await post({ host: H, origin: `http://${H}` })).status).toBe(200);
    expect((await post({ host: "evil.example:5858", origin: "http://evil.example:5858" })).status).toBe(403);
    expect((await post({ host: H, origin: `http://${H}`, "x-forwarded-for": "10.0.0.2" })).status).toBe(403);
    expect((await post({ host: H, origin: "http://localhost:9999" })).status).toBe(403);
    const N = "noc-1.localhost:5859"; // test-only: a remote's readable name
    addHostLabel("noc-1"); // the laptop registers it with `nodes label`
    expect((await post({ host: "other.localhost:5859", origin: "http://other.localhost:5859" })).status).toBe(403); // an unregistered label
    expect((await post({ host: N, origin: `http://${N}` })).status).toBe(200);
    expect((await post({ host: N, origin: `http://${H}` })).status).toBe(403);
    expect((await post({ host: "evil.com.localhost.:5859", origin: "http://evil.com.localhost.:5859" })).status).toBe(403);
  });

  test("a request body over the cap is 413; the static redirect keeps the query and never starts with //", async () => {
    const t = fakeVite();
    const { root } = proj({ "sub/index.html": "x" });
    const reg = newReg();
    const p = reg.start(root, { kind: "port", port: t.port });
    const big = await fetch(url(p.port, "/up"), { method: "POST", body: new Uint8Array(MAX_PROXY_BODY_BYTES + 1) });
    expect(big.status).toBe(413);
    const s = reg.start(root, { kind: "static" });
    expect((await fetch(url(s.port, "/sub?a=1"), { redirect: "manual" })).headers.get("location")).toBe("/sub/?a=1");
    expect((await fetch(url(s.port, "//sub"), { redirect: "manual" })).headers.get("location")?.startsWith("//")).toBe(false);
  });
});

describe("preview REST module", () => {
  const getH = { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" };
  const get = (mod: ReturnType<typeof makePreviewModule>, db: never, path: string, session = RW) => {
    const u = new URL(`${BASE}${path}`);
    return Promise.resolve(mod.read(db, u, new Request(u, { headers: getH }), session, PORT)) as Promise<Response>;
  };

  test("create, list, detect, close; bad bodies, dashboard port and read-only are refused", async () => {
    const { root, cwd, db } = proj({ "index.html": "<p>x</p>", "package.json": JSON.stringify({ scripts: { dev: "vite" } }) });
    const reg = newReg();
    const mod = makePreviewModule(reg, async (r) => ({ scripts: [], staticEntry: "index.html", ports: [{ port: 1, pid: 2, name: r }] }));
    const q = `?root=${encodeURIComponent(cwd)}`;
    const p = `/api/workspace/preview${q}`;
    expect(mod.isWrite("POST", "/api/workspace/preview")).toBe(true);
    expect(mod.isWrite("GET", "/api/workspace/preview/detect")).toBe(false);

    const created = await write(mod, db, "POST", p, { kind: "static" });
    expect(created.status).toBe(201);
    const info = (await created.json()) as { id: string; port: number };
    expect((await write(mod, db, "POST", p, { kind: "static" }).then((r) => r.json())) as { id: string }).toMatchObject({ id: info.id });
    expect(((await (await get(mod, db as never, p)).json()) as { items: unknown[] }).items).toHaveLength(1);
    expect(await (await get(mod, db as never, `/api/workspace/preview/detect${q}`)).json()).toMatchObject({ staticEntry: "index.html" });

    expect((await write(mod, db, "POST", p, { kind: "port", port: 0 })).status).toBe(400);
    expect((await write(mod, db, "POST", p, { kind: "port", port: "80" })).status).toBe(400);
    expect((await write(mod, db, "POST", p, { kind: "other" })).status).toBe(400);
    expect((await write(mod, db, "POST", p, { kind: "port", port: PORT })).status).toBe(400); // the dashboard
    expect((await write(mod, db, "POST", p, { kind: "port", port: info.port })).status).toBe(400); // a preview itself
    expect((await write(mod, db, "POST", p, { kind: "static" }, { session: RO })).status).toBe(403);
    expect((await write(mod, db, "POST", p, { kind: "static" }, { headers: { "x-cm-token": "bad" } })).status).toBe(403);
    expect((await get(mod, db as never, p, RO)).status).toBe(403);

    expect((await write(mod, db, "DELETE", `${p}&id=nope`)).status).toBe(404);
    expect((await write(mod, db, "DELETE", `${p}&id=${info.id}`)).status).toBe(200);
    expect(await reg.list(root)).toEqual([]);
  });
});

test("injectClient puts the tag first in head, after the doctype, or at the start", () => {
  expect(injectClient("<HEAD lang=x><title>")).toBe(`<HEAD lang=x><script src="${CLIENT_PATH}"></script><title>`);
  expect(injectClient("<!DOCTYPE html><p>")).toBe(`<!DOCTYPE html><script src="${CLIENT_PATH}"></script><p>`);
  expect(injectClient("<p>")).toBe(`<script src="${CLIENT_PATH}"></script><p>`);
});
