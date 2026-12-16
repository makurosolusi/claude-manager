import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSOLE_CSP } from "../src/console.route.ts";
import { ADMIN, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
afterEach(() => s?.close());

describe("console route", () => {
  test("serves the HTML, JS and CSS with the CSP and no CORS headers", async () => {
    s = makeServer();
    for (const [path, type] of [["/", "text/html"], ["/app.js", "text/javascript"], ["/app.css", "text/css"]] as const) {
      const r = await s.call("GET", path);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain(type);
      expect(r.headers.get("content-security-policy")).toBe(CONSOLE_CSP);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("the CSP is exactly the designed policy", () => {
    expect(CONSOLE_CSP).toBe("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  });

  test("the page loads only its own files and has no inline script or style", async () => {
    s = makeServer();
    const html = await (await s.call("GET", "/")).text();
    expect(html).toContain('src="/app.js"');
    expect(html).toContain('href="/app.css"');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    expect(html).not.toContain("<style");
    expect(html).not.toContain("style=");
  });

  test("the bundle is the console, not an empty file", async () => {
    s = makeServer();
    const js = await (await s.call("GET", "/app.js")).text();
    expect(js).toContain("Feedback console");
    expect(js).toContain("/v1/admin/items");
    expect((await (await s.call("GET", "/app.css")).text()).length).toBeGreaterThan(1000);
  });

  test("no console source renders report text as HTML or touches cookies and localStorage", async () => {
    const base = join(import.meta.dir, "../console/src");
    const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(base)];
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const src = await Bun.file(join(base, f)).text();
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|document\.cookie|localStorage/);
    }
  });

  test("FEEDBACK_PAGE_TOKEN guards the page only; the files hold no data and stay open", async () => {
    s = makeServer({ FEEDBACK_PAGE_TOKEN: "page-token-0123456789-abcdef" });
    expect((await s.call("GET", "/")).status).toBe(401);
    expect((await s.call("GET", "/app.js")).status).toBe(200);
  });

  test("the API keeps answering 401 without the token (the page does not open it)", async () => {
    s = makeServer();
    expect((await s.call("GET", "/v1/admin/items")).status).toBe(401);
    expect((await s.call("GET", "/v1/admin/items", { token: ADMIN })).status).toBe(200);
  });
});

describe("compiled binary", () => {
  test("serves the console from inside the executable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-bin-"));
    const out = join(dir, "app-test");
    const root = join(import.meta.dir, "..");
    let proc: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const build = Bun.spawnSync([process.execPath, "build", "--compile", "src/index.ts", "--outfile", out], { cwd: root, stderr: "pipe" });
      expect(build.exitCode, build.stderr.toString()).toBe(0);
      const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
      const port = probe.port;
      await probe.stop(true);
      // Run it from the temp folder: nothing may be read from the project's console/ folder.
      proc = Bun.spawn([out], { cwd: dir, env: { PATH: process.env.PATH ?? "", FEEDBACK_ADMIN_TOKEN: ADMIN, FEEDBACK_DATA_DIR: join(dir, "data"), PORT: String(port) }, stdout: "ignore", stderr: "ignore" });
      const base = `http://127.0.0.1:${port}`;
      let page: Response | undefined;
      for (let i = 0; i < 100 && !page; i++) page = await fetch(`${base}/`).catch(() => undefined) ?? (await Bun.sleep(100), undefined);
      expect(page?.status).toBe(200);
      expect(page?.headers.get("content-security-policy")).toBe(CONSOLE_CSP);
      expect(await page?.text()).toContain('src="/app.js"');
      const js = await fetch(`${base}/app.js`);
      expect(js.status).toBe(200);
      expect((await js.text()).length).toBeGreaterThan(100_000);
      expect((await fetch(`${base}/app.css`)).status).toBe(200);
    } finally {
      proc?.kill();
      await proc?.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
