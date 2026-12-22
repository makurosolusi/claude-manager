import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { DASHBOARD_PORT_DEFAULT, isDashboardAddress, namesDashboard } from "../src/browser/browser.dashboard.ts";
import { openAsOwner } from "../src/browser/browser.owner.ts";
import { shotsDir } from "../src/browser/browser.paths.ts";
import { setControl } from "../src/browser/browser.control.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { browserPageTool } from "../src/mcp/mcp.browser.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { permissionTarget, refuseWhileAgentWatches } from "../src/server/browser.permissions.api.ts";
import type { PermissionWatch } from "../src/server/browser.permissions.ts";
import { DEFAULT_DASHBOARD_PORT } from "../src/server/dashboard.api.ts";
import { dashboardsDir, registerDashboard } from "../src/server/dashboard.registry.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// T-985: an agent's browser neither opens nor reads the owner's dashboard; the owner's own browsers are not restricted.
useTempHome();
const OWNER: Caller = { agent: false, id: null, by: "dashboard" };
const ID = "b-abcdef12-1";
let rig: Rig;
let site: PageServer;
/** Stands in for the running dashboard: registered as one, on a port that is not the one in the settings. */
let dash: PageServer;
let said: string[];
beforeEach(async () => {
  rig = makeRig();
  [site, dash] = [await start(), await start()];
  said = [];
  registerDashboard(dash.port);
});
afterEach(async () => {
  permissionTarget.watch = null;
  await Promise.all([site.stop(), dash.stop()]);
  rig.stop();
});

const io = (who: Caller = caller()): BrowserIo => ({ deps: rig.deps, caller: who, out: (t) => void said.push(t), err: (t) => void said.push(t) });
const run = (args: string[], who = caller()) => runBrowser(args, io(who));
const dashboard = () => `${dash.url}/account`;
const pageUrl = async () => (await rig.fake.run(["--session", ID, "get", "url"])).out.trim();
/** The page goes to the dashboard without a verb of ours: a script, a timer. */
const moves = () => rig.fake.run(["--session", ID, "open", dashboard()]);
const config = (c: object) => (mkdirSync(appDir(), { recursive: true }), writeFileSync(join(appDir(), "config.json"), JSON.stringify(c)));

describe("which addresses are the dashboard's", () => {
  test("every loopback spelling and every address of this computer, on the port it really uses", () => {
    const own = Object.values(networkInterfaces()).flat().filter((n) => n?.family === "IPv4").map((n) => n!.address);
    const hosts = ["127.0.0.1", "127.1", "0x7f000001", "2130706433", "127.0.0.2", "localhost", "LOCALHOST.", "0.0.0.0", "[::1]", "[::]", "[::ffff:127.0.0.1]", "studio.localhost", "u:p@localhost", ...own];
    for (const h of hosts) {
      for (const at of [`http://${h}:${dash.port}/#/inbox`, `${h}:${dash.port}`, `http:${h}:${dash.port}`]) expect([at, isDashboardAddress(at)]).toEqual([at, true]);
      expect([h, isDashboardAddress(`http://${h}:${site.port}/`)]).toEqual([h, false]);
    }
    expect(isDashboardAddress(`http://example.com:${dash.port}/`)).toBe(false);
  });

  test("the default port, the port in the settings, and the running one after the setting changed", () => {
    expect(DASHBOARD_PORT_DEFAULT).toBe(DEFAULT_DASHBOARD_PORT);
    expect(isDashboardAddress(`http://localhost:${DEFAULT_DASHBOARD_PORT}/`)).toBe(true);
    config({ dashboardPort: 6123 });
    expect([6123, dash.port, DEFAULT_DASHBOARD_PORT].map((p) => isDashboardAddress(`http://localhost:${p}/`))).toEqual([true, true, false]);
  });

  test("a dashboard that is gone frees its port", () => {
    writeFileSync(join(dashboardsDir(), "99999999.json"), JSON.stringify({ pid: 99999999, port: 6200, startedAt: "2026-01-01T00:00:00Z", version: "1", agentSession: null }));
    expect(isDashboardAddress("http://localhost:6200/")).toBe(false);
  });

  test("a tunnel to another machine's dashboard and the owner's allowedHosts", () => {
    const db = openNodesDb();
    db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('noc', 5858, 5757, 1)");
    db.close();
    expect(isDashboardAddress("http://noc.localhost:5858/")).toBe(true);
    config({ allowedHosts: ["dash.example.com", "box.example.com:8443"] });
    expect(["https://dash.example.com/", `http://dash.example.com:${dash.port}/`, "https://box.example.com:8443/"].map(isDashboardAddress)).toEqual([true, true, true]);
    expect(["https://dash.example.com:3000/", "https://box.example.com/"].map(isDashboardAddress)).toEqual([false, false]);
  });

  test("an address inside code or a list of commands", () => {
    expect(namesDashboard(`["open http://127.0.0.1:${dash.port}/x", "snapshot"]`)).toBe(true);
    expect(namesDashboard(`location.href='//localhost:${dash.port}'`)).toBe(true);
    expect(namesDashboard(`document.querySelector("a").href = "${site.url}"`)).toBe(false);
  });
});

describe("an agent's browser by address", () => {
  test("open is refused before anything starts, and says what to do instead", async () => {
    await expect(run(["open", dashboard()])).rejects.toThrow(/start a copy on another port with a temporary HOME/);
    await expect(run(["open", dashboard()])).rejects.toMatchObject({ code: "forbidden" });
    expect(readSessions()).toEqual([]);
    expect(readFileSync(policyAuditFilePath(), "utf8")).toContain("owner-dashboard");
  });

  test("every other way to name it is refused and the page stays where it was", async () => {
    await run(["open", `${site.url}/account`]);
    const forms = [["--json", "open", dashboard()], ["goto", dashboard()], ["navigate", `localhost:${dash.port}`], ["--json", "goto", dashboard()], ["tab", "new", dashboard()], ["goto", "--headers", "{}", dashboard()],
      ["batch", `open ${dashboard()}`, "snapshot"], ["eval", `location.href = "${dashboard()}"`], ["--json", "record", "start", "/tmp/x.webm", dashboard()]];
    for (const args of forms) await expect(run([...args, "--session", ID])).rejects.toThrow(/owner's own dashboard/);
    expect(await pageUrl()).toBe(`${site.url}/account`);
    expect(await run(["--json", "open", `${site.url}/buttons`])).toBe(0);
  });
});

describe("a page that got there by itself", () => {
  test("a redirect of open: the browser is closed again and no thumbnail is kept", async () => {
    const hop = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.redirect(dashboard(), 302) });
    try {
      await expect(run(["open", `http://127.0.0.1:${hop.port}/`])).rejects.toThrow(/owner's own dashboard/);
    } finally {
      await hop.stop(true);
    }
    expect(readSessions()).toEqual([]);
    expect(rig.fake.calls().some((c) => c.argv.includes("screenshot"))).toBe(false);
  });

  test("a link: nothing of the page is printed, and it can only leave", async () => {
    await run(["open", `${site.url}/account`]);
    const real = rig.deps.run;
    rig.deps.run = async (argv, stdin) => {
      const r = await real(argv, stdin);
      if (argv.includes("click")) await moves();
      return r;
    };
    said.length = 0;
    expect(await run(["click", "#go"])).toBe(1);
    expect(said.join("\n")).toMatch(/^this is the owner's own dashboard/);
    rig.deps.run = real;
    const clicks = rig.fake.clicks(ID).length;
    for (const args of [["snapshot"], ["click", "#go"], ["get", "text", "body"], ["fill", "#x", "hi"], ["eval", "1"]]) expect([args[0], await run(args)]).toEqual([args[0], 1]);
    expect(rig.fake.clicks(ID)).toHaveLength(clicks);
    expect(await run(["--json", "open", `${site.url}/account`])).toBe(0);
    expect(await run(["snapshot"])).toBe(0);
  });

  test("a script: a read asks the browser where it is, so no screenshot is taken, and the next click is refused", async () => {
    await run(["open", `${site.url}/account`]);
    await moves();
    expect(await run(["shot"])).toBe(1);
    expect(existsSync(shotsDir()) ? readdirSync(shotsDir()) : []).toEqual([]);
    expect(await run(["click", "#go"])).toBe(1);
    expect(rig.fake.clicks(ID)).toEqual([]);
  });

  test("the manager's browser_page tool reads nothing there either", async () => {
    await run(["open", `${site.url}/account`]);
    await moves();
    const r = await browserPageTool({ managerId: "abcdef123456", call: async () => ({}) }, { deps: () => rig.deps }).handler({ op: "look" });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).toContain("owner's own dashboard");
  });
});

describe("the owner", () => {
  test("opens his dashboard in the in-app Browser and in his terminal", async () => {
    const rec = await openAsOwner({ profile: "mine", url: dashboard() }, OWNER, rig.deps);
    expect(rec.id).toBe("b-owner-1");
    expect(await run(["open", dashboard()], { agent: false, id: "abcdef123456", by: "cli" })).toBe(0);
    expect(await run(["snapshot"], { agent: false, id: "abcdef123456", by: "cli" })).toBe(0);
  });

  test("uses his dashboard in a browser he took over; the agent cannot read along, and reads again after he left", async () => {
    await run(["open", `${site.url}/account`]);
    await setControl(ID, "owner", "dashboard");
    await moves();
    expect(await run(["snapshot"])).toBe(1);
    expect(await pageUrl()).toBe(dashboard()); // his page is left alone
    expect(await run(["click", "#go"])).toBe(75);
    await rig.fake.run(["--session", ID, "open", `${site.url}/account`]);
    expect(await run(["snapshot"])).toBe(0);
  });
});

describe("the server's refusal for what no agent may see", () => {
  const ask = () => refuseWhileAgentWatches(new Request(`http://127.0.0.1:${dash.port}/api/people-chat`, { headers: { host: `127.0.0.1:${dash.port}` } }));
  const watching = (hosts: string[] | null) => {
    permissionTarget.watch = { agentShowing: async (d: { has(h: string): boolean }) => (hosts === null ? { id: ID, sure: false } : hosts.some((h) => d.has(h)) ? { id: ID, sure: true } : null) } as unknown as PermissionWatch;
  };

  test("while an agent's browser shows this dashboard at any of its addresses, or while that is unknown", async () => {
    for (const h of [`127.0.0.1:${dash.port}`, `localhost:${dash.port}`, `studio.localhost:${dash.port}`]) {
      watching([h]);
      expect((await ask())?.status).toBe(409);
    }
    watching(null);
    expect(((await (await ask())!.json()) as { error: string }).error).toContain("Cannot see right now");
    watching(["example.com", `127.0.0.1:${site.port}`]);
    expect(await ask()).toBeNull();
  });

  test("without a connection to the browsers it goes by the session files, and refuses when unsure", async () => {
    expect(await ask()).toBeNull();
    await run(["open", `${site.url}/account`]);
    expect((await ask())?.status).toBe(409);
    updateSession(ID, (s) => void (s.control = "owner"));
    expect(await ask()).toBeNull();
  });
});
