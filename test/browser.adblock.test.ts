import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AD_BLOCK_NOTE, adBlockArg, adBlockOn, blockedOpenError, dropBlockedFailures, isAdHost } from "../src/browser/browser.adblock.ts";
import { buildLaunchArgs } from "../src/browser/browser.launch.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

const RULES = "--host-resolver-rules=";

describe("isAdHost", () => {
  test("a listed host, its subdomains, any case and a port", () => {
    for (const h of ["doubleclick.net", "stats.g.DoubleClick.net", "googlesyndication.com:443", "cdn.taboola.com", "x.cdn.taboola.com", "adnxs.com."]) expect(isAdHost(h)).toBe(true);
  });

  test("logins, consent, parents of listed hosts and look-alikes are not blocked", () => {
    for (const h of ["", "analytics.google.com", "tagmanager.google.com", "connect.facebook.net", "notdoubleclick.net", "doubleclick.net.example.com", "taboola.com", "google.com", "tiktok.com"]) expect(isAdHost(h)).toBe(false);
  });

  test("the flag maps every listed host and its subdomains", () => {
    expect(adBlockArg().startsWith(`${RULES}MAP doubleclick.net ~NOTFOUND, MAP *.doubleclick.net ~NOTFOUND, `)).toBe(true);
    expect(adBlockArg()).not.toContain("facebook");
  });

  test("blockedOpenError takes an address with or without a scheme, and nothing else", () => {
    expect(blockedOpenError("https://ad.doubleclick.net/x")).toContain("--with-ads");
    expect(blockedOpenError("clarity.ms/tag")).toContain("clarity.ms is blocked here as an ad or tracker host");
    for (const a of ["https://example.com/?u=doubleclick.net", "not an address", ""]) expect(blockedOpenError(a)).toBeNull();
  });

  test("failed requests to listed hosts are dropped; real failures stay", () => {
    const out = "page: a\nnetwork: failed GET googleads.g.doubleclick.net/x net::ERR_NAME_NOT_RESOLVED\nnetwork: failed GET https://www.clarity.ms:443/t net::ERR_NAME_NOT_RESOLVED\nnetwork: failed GET broken.example/x net::ERR_NAME_NOT_RESOLVED\nnetwork: failed GET /missing404 404\nnetwork: failed GET sb.scorecardresearch.com/b";
    expect(dropBlockedFailures(out)).toBe("page: a\nnetwork: failed GET broken.example/x net::ERR_NAME_NOT_RESOLVED\nnetwork: failed GET /missing404 404\n");
  });
});

describe("launch flag", () => {
  const base = { session: "b-x-1", profileDir: "/p", chrome: { path: "/c", version: "140.0.0.0", major: 140 }, platform: "darwin" };
  const chromeArgs = (a: string[]) => a[a.indexOf("--args") + 1]!.split("\n");

  test("only blockAds adds it, and the other flags stay as they are", () => {
    const plain = chromeArgs(buildLaunchArgs(base));
    expect(plain.some((a) => a.startsWith(RULES))).toBe(false);
    expect(chromeArgs(buildLaunchArgs({ ...base, blockAds: true }))).toEqual([...plain, adBlockArg()]);
  });
});

describe("sessions", () => {
  let rig: Rig;
  let site: PageServer;
  beforeEach(async () => {
    rig = makeRig();
    site = await start();
  });
  afterEach(async () => {
    await site.stop();
    rig.stop();
  });

  const open = (o: Partial<Parameters<typeof openSession>[0]> = {}) => openSession({ url: `${site.url}/account`, profile: "admin", ...o }, caller(), rig.deps);
  const blockedAtLaunch = (id: string) => rig.fake.calls().find((c) => c.argv.includes("open") && c.argv.includes(id))!.argv.some((a) => a.includes(RULES));
  const config = (text: string) => {
    const home = process.env.CLAUDE_MANAGER_HOME!;
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), text);
  };

  test("an agent's page is blocked by default and the record says so", async () => {
    const { id } = await open();
    expect(blockedAtLaunch(id)).toBe(true);
    expect(readSession(id)?.adsBlocked).toBe(true);
  });

  test("--with-ads, the setting off, the owner's, a headed and a video browser are never blocked", async () => {
    const others = [
      await open({ profile: "a", withAds: true }),
      await open({ profile: "b", owner: { by: "test", login: false } }),
      await open({ profile: "c", headed: true }),
      await open({ profile: "d", owner: { by: "test", login: false, videoSite: "tiktok" } }),
    ];
    config(JSON.stringify({ browserBlockAds: false }));
    others.push(await open({ profile: "e" }));
    for (const { id } of others) {
      expect(blockedAtLaunch(id)).toBe(false);
      expect(readSession(id)?.adsBlocked).toBeUndefined();
    }
  });

  test("the owner typing `browser open` in his own terminal is not blocked and gets no note", async () => {
    const out: string[] = [];
    const owner = { agent: false, id: null, by: "cli" };
    await runBrowser(["open", `${site.url}/account`], { out: (l) => void out.push(l), err: () => {}, caller: owner, deps: rig.deps } as Parameters<typeof runBrowser>[1]);
    const id = /^opened (\S+)/.exec(out[0]!)![1]!;
    expect(blockedAtLaunch(id)).toBe(false);
    expect(readSession(id)?.adsBlocked).toBeUndefined();
    expect(out.join("\n")).not.toContain(AD_BLOCK_NOTE);
  });

  test("an unreadable config counts as on and the open works", async () => {
    config("{ torn");
    expect(adBlockOn()).toBe(true);
    expect(blockedAtLaunch((await open()).id)).toBe(true);
  });

  test("`browser open` prints the note when blocked and not with --with-ads", async () => {
    const lines = async (args: string[]) => {
      const out: string[] = [];
      await runBrowser(["open", `${site.url}/account`, ...args], { out: (l) => void out.push(l), err: () => {}, caller: caller(), deps: rig.deps } as Parameters<typeof runBrowser>[1]);
      return out;
    };
    const blocked = await lines(["--profile", "a"]);
    expect(blocked[0]).toStartWith("opened ");
    expect(blocked[1]).toBe(`note: ${AD_BLOCK_NOTE}`);
    expect((await lines(["--profile", "b", "--with-ads"])).join("\n")).not.toContain(AD_BLOCK_NOTE);
  });

  test("opening a listed host fails and says why", async () => {
    const run = rig.deps.run;
    rig.deps.run = async (argv, stdin) => (argv.includes("open") ? { code: 1, out: "", err: "✗ net::ERR_NAME_NOT_RESOLVED\n" } : run(argv, stdin));
    await expect(open({ url: "https://ad.doubleclick.net/" })).rejects.toThrow("ad.doubleclick.net is blocked here as an ad or tracker host");
    await expect(open({ url: "https://broken.example/" })).rejects.toThrow("ERR_NAME_NOT_RESOLVED");
  });

  test("in a blocked session, goto names the block and only real failures are shown", async () => {
    const { id } = await open();
    const run = rig.deps.run;
    rig.deps.run = async (argv, stdin) => {
      if (argv.includes("goto")) return { code: 1, out: "", err: "✗ net::ERR_NAME_NOT_RESOLVED\n" };
      if (argv.includes("click")) return { code: 0, out: "✓ Done\nnetwork: failed GET a.doubleclick.net/x net::ERR_NAME_NOT_RESOLVED\nnetwork: failed GET broken.example/x net::ERR_NAME_NOT_RESOLVED\n", err: "" };
      return run(argv, stdin);
    };
    const went = await execVerb(id, ["goto", "doubleclick.net"], caller(), rig.deps);
    expect(went.code).toBe(1);
    expect(went.err).toContain("--with-ads");
    const clicked = await execVerb(id, ["click", "@e1"], caller(), rig.deps);
    expect(clicked.out).toContain("broken.example");
    expect(clicked.out).not.toContain("doubleclick");
  });
});
