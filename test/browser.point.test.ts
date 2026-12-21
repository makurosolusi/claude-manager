import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimPointed, POINT_TTL_MS } from "../src/browser/browser.act.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { execVerb } from "../src/browser/browser.exec.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { claimSession, readSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { activeTargetOf, pointCdpMessage, pointRoute, pointText, resolvePoint, type PointHit } from "../src/server/browser.point.ts";
import { caller } from "./browser/session.deps";

const SECRET = "Dummy-Name-5521"; // test-only

describe("point text and the CDP allowlist", () => {
  test("role and name; a password field never says more; remembered secrets are masked", () => {
    expect(pointText({ role: "button", name: "  Sign \n in ", password: false })).toBe('button "Sign in"');
    expect(pointText({ role: "link", name: "", password: false })).toBe("link");
    expect(pointText({ role: "textbox", name: "anything", password: true })).toBe("password field");
    expect(pointText({ role: "cell", name: `hi ${SECRET}`, password: false }, (t) => t.replace(SECRET, "***"))).toBe('cell "hi ***"');
  });

  test("only lookup methods may be sent", () => {
    expect(JSON.parse(pointCdpMessage(1, "DOM.getNodeForLocation", { x: 1, y: 2 }, "s"))).toEqual({ id: 1, method: "DOM.getNodeForLocation", params: { x: 1, y: 2 }, sessionId: "s" });
    for (const m of ["Input.dispatchMouseEvent", "Runtime.evaluate", "Page.navigate", "DOM.setAttributeValue"]) expect(() => pointCdpMessage(1, m, {})).toThrow(/may not send/);
  });

  test("the active tab's target comes from `tab list --json`", async () => {
    const out = JSON.stringify({ success: true, data: { tabs: [{ active: false, targetId: "A" }, { active: true, targetId: "B" }] } });
    expect(await activeTargetOf(async () => ({ code: 0, out, err: "" }), "b-1")).toBe("B");
    expect(await activeTargetOf(async () => ({ code: 0, out: "nope", err: "" }), "b-1")).toBeNull();
    expect(await activeTargetOf(async () => ({ code: 1, out: "", err: "x" }), "b-1")).toBeNull();
  });
});

describe("resolvePoint against a fake page", () => {
  type Node = { tag: string; attrs: string[]; role: string; name: string; ignored?: boolean };
  const nodes: Record<number, Node> = {
    4: { tag: "button", attrs: ["aria-label", "Sign in now"], role: "button", name: "Sign in now" },
    3: { tag: "input", attrs: ["type", "password", "value", SECRET], role: "textbox", name: "Password" },
    7: { tag: "div", attrs: [], role: "generic", name: "x", ignored: true },
  };
  const at = (x: number) => (x < 50 ? 4 : x < 100 ? 3 : 7);
  const methods: string[] = [];
  let server: { port?: number; stop(force: boolean): unknown };
  let url = "";
  beforeAll(() => {
    server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("cdp", { status: 426 })),
      websocket: {
        message(ws, raw) {
          const m = JSON.parse(String(raw)) as { id: number; method: string; params: Record<string, any> };
          methods.push(m.method);
          const reply = (result: object) => void ws.send(JSON.stringify({ id: m.id, result }));
          if (m.method === "Target.attachToTarget") return reply({ sessionId: "S1" });
          if (m.method === "DOM.getNodeForLocation") return reply({ backendNodeId: at(m.params.x) });
          const n = nodes[m.params.backendNodeId]!;
          if (m.method === "DOM.describeNode") return reply({ node: { localName: n.tag, attributes: n.attrs } });
          if (m.method === "Accessibility.getPartialAXTree") return reply({ nodes: [{ ignored: !!n.ignored, role: { value: n.role }, name: { value: n.name } }] });
        },
      },
    });
    url = `ws://127.0.0.1:${server.port}/devtools/browser/FAKE`;
  });
  afterAll(() => server.stop(true));

  test("finds role and name under the point with lookup methods only", async () => {
    expect(await resolvePoint(url, "T1", 10, 10)).toEqual({ role: "button", name: "Sign in now", password: false });
    expect(new Set(methods)).toEqual(new Set(["Target.attachToTarget", "DOM.getNodeForLocation", "DOM.describeNode", "Accessibility.getPartialAXTree"]));
  });

  test("a password field is flagged and its value never comes back", async () => {
    const hit = await resolvePoint(url, "T1", 60, 10);
    expect(hit.password).toBe(true);
    expect(pointText(hit)).toBe("password field");
    expect(JSON.stringify(hit)).not.toContain(SECRET);
  });

  test("an ignored node is named by its tag only", async () => {
    expect(await resolvePoint(url, "T1", 120, 10)).toEqual({ role: "div", name: "", password: false });
  });

  test("a non-local address is refused before connecting", async () => {
    await expect(resolvePoint("ws://example.com/devtools/browser/x", "T1", 1, 1)).rejects.toThrow(/not a local/);
  });
});

describe("pointRoute and the agent's next command", () => {
  let home: string;
  let saved: string | undefined;
  let id: string;
  const rec = (i: string): StoredSession => ({
    id: i, owner: { callerId: "c1", agent: "manager", task: "" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
    createdAt: 1, lastBeat: 1, lastAction: "open", url: "a.test/", control: "agent", attention: null, headed: false,
  });
  const tabs = JSON.stringify({ data: { tabs: [{ active: true, targetId: "T9" }] } });
  const deps = { run: async (argv: string[]) => ({ code: 0, out: argv.includes("tab") ? tabs : "✓ Done", err: "" }), now: Date.now } as unknown as BrowserDeps;
  const fake = (hit: PointHit) => ({ resolve: async (_u: string, target: string, x: number, y: number) => (expect([target, x, y]).toEqual(["T9", 12, 34]), hit), cdpUrl: async () => "ws://127.0.0.1:1/devtools/browser/x" });
  beforeEach(() => {
    saved = process.env.CLAUDE_MANAGER_HOME;
    home = mkdtempSync(join(tmpdir(), "bpoint-"));
    process.env.CLAUDE_MANAGER_HOME = home;
    id = claimSession("c1", rec).id;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });

  test("a bad body is 400, an unknown session 404", async () => {
    expect((await pointRoute(id, { x: "1", y: 2 }, deps, fake({ role: "a", name: "", password: false }))).status).toBe(400);
    expect((await pointRoute(id, { x: -1, y: 2 }, deps, fake({ role: "a", name: "", password: false }))).status).toBe(400);
    expect((await pointRoute("b-zz-9", { x: 1, y: 2 }, deps, fake({ role: "a", name: "", password: false }))).status).toBe(404);
  });

  test("the element is kept masked and told once to the agent's next command", async () => {
    updateSession(id, (s) => rememberSecrets(s, [SECRET]));
    const r = await pointRoute(id, { x: 12.4, y: 33.6 }, deps, fake({ role: "row", name: `Order ${SECRET}`, password: false }));
    expect(r.status).toBe(200);
    expect(readSession(id)?.pointed?.text).toBe('row "Order ***"');
    const first = await execVerb(id, ["snapshot"], caller("c1"), deps);
    expect(first.out).toContain('Owner points at: row "Order ***".');
    expect((await execVerb(id, ["snapshot"], caller("c1"), deps)).out).not.toContain("Owner points at");
  });

  test("a stale pointing is dropped, not told", () => {
    updateSession(id, (s) => void (s.pointed = { text: "link", at: 1000 }));
    expect(claimPointed(id, 1000 + POINT_TTL_MS + 1)).toBeNull();
    expect(readSession(id)?.pointed).toBeNull();
  });

  test("a lookup failure is a 502 with the reason", async () => {
    const r = await pointRoute(id, { x: 1, y: 2 }, deps, { resolve: async () => { throw new Error("nothing is under that point"); }, cdpUrl: async () => "ws://127.0.0.1:1/x" });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain("nothing is under that point");
  });
});
