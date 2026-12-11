import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserResolvesNames, bundleEngine, macDefaultBrowser, openUrl, type BundleFs } from "../src/commands/remotes.browser.ts";
import { dnsLabel, ipUrl, nameUrl } from "../src/nodes/remotes.label.ts";
import { remoteIpUrl, remoteUrl } from "../src/nodes/remotes.service.ts";
import { tunnelAddress } from "../src/web/lib/remotes.address.ts";

describe("dnsLabel", () => {
  test("lowercases, maps other characters to '-', collapses repeats and trims '-'", () => {
    expect(dnsLabel("noc-1")).toBe("noc-1");
    expect(dnsLabel("NOC_1")).toBe("noc-1");
    expect(dnsLabel("  Office  Mac!! ")).toBe("office-mac");
    expect(dnsLabel("a..b__c")).toBe("a-b-c");
    expect(dnsLabel("--x--")).toBe("x");
    expect(dnsLabel("büro.local")).toBe("b-ro-local");
  });

  test("caps at 63 characters without a trailing '-', and falls back to remote", () => {
    expect(dnsLabel("a".repeat(80))).toBe("a".repeat(63));
    expect(dnsLabel(`${"a".repeat(62)}-b`)).toBe("a".repeat(62));
    expect(dnsLabel("")).toBe("remote");
    expect(dnsLabel("___")).toBe("remote");
  });

  test("the name and IP addresses keep the port", () => {
    expect(nameUrl("Noc 1", 5859)).toBe("http://noc-1.localhost:5859/");
    expect(ipUrl(5859)).toBe("http://127.0.0.1:5859/");
    expect(remoteUrl({ name: "noc-1", localPort: 5859, localhostNames: true })).toBe("http://noc-1.localhost:5859/");
    expect(remoteUrl({ name: "noc-1", localPort: 5859, localhostNames: false })).toBe("http://127.0.0.1:5859/");
    expect(remoteIpUrl({ localPort: 5859 })).toBe("http://127.0.0.1:5859/");
  });
});

describe("openUrl (remotes open)", () => {
  const NAME = "http://noc-1.localhost:5859/";
  const IP = "http://127.0.0.1:5859/";
  const no = async () => false;
  const R = { name: "noc-1", localPort: 5859, localhostNames: true };
  const notFound = () => null;

  test("the name when the OS resolves it, without asking for the browser", async () => {
    let asked = false;
    expect(await openUrl(R, { resolves: async (h) => h === "noc-1.localhost", defaultBrowser: async () => { asked = true; return "com.apple.safari"; }, platform: "darwin" })).toEqual({ url: NAME, note: null });
    expect(asked).toBe(false);
  });

  test("on macOS the name for Chromium and Firefox family browsers", async () => {
    for (const id of ["com.google.chrome", "com.google.chrome.canary", "org.mozilla.firefox", "com.brave.browser", "com.microsoft.edgemac", "company.thebrowser.browser"]) {
      expect((await openUrl(R, { resolves: no, defaultBrowser: async () => id, findApp: () => { throw new Error("fast path expected"); }, platform: "darwin" })).url).toBe(NAME);
    }
  });

  test("127.0.0.1 with a reason for Safari or an unknown browser", async () => {
    const r = await openUrl(R, { resolves: no, defaultBrowser: async () => "com.apple.safari", findApp: notFound, platform: "darwin" });
    expect(r.url).toBe(IP);
    expect(r.note).toMatch(/noc-1\.localhost.*com\.apple\.safari.*Safari before macOS 26/);
  });

  test("127.0.0.1 with an update hint when the remote does not accept the name, before any lookup", async () => {
    const r = await openUrl({ ...R, localhostNames: false }, { resolves: async () => { throw new Error("no lookup expected"); } });
    expect(r).toEqual({ url: IP, note: "opening 127.0.0.1: update claude-manager on noc-1 to use noc-1.localhost" });
  });

  test("an unknown id is judged by its bundle: Chromium gets the name, WebKit gets 127.0.0.1", async () => {
    const fs = fakeFs(EGO);
    expect((await openUrl(R, { resolves: no, defaultBrowser: async () => "com.citrolabs.ego.lite", findApp: () => "/Applications/ego lite.app", fs, platform: "darwin" })).url).toBe(NAME);
    expect((await openUrl(R, { resolves: no, defaultBrowser: async () => "com.kagi.kagimacos", findApp: () => "/Applications/Orion.app", fs, platform: "darwin" })).url).toBe(IP);
  });

  test("127.0.0.1 with the cause when the default browser cannot be read", async () => {
    const r = await openUrl(R, { resolves: no, defaultBrowser: async () => { throw new Error("cannot read the default browser (plutil exit 1)"); }, platform: "darwin" });
    expect(r).toEqual({ url: IP, note: "opening 127.0.0.1: cannot read the default browser (plutil exit 1)" });
  });

  test("127.0.0.1 elsewhere when the OS does not resolve the name", async () => {
    const r = await openUrl(R, { resolves: no, platform: "linux" });
    expect(r.url).toBe(IP);
    expect(r.note).toMatch(/does not resolve noc-1\.localhost/);
  });
});

/** A fake bundle tree: every listed path exists, and a directory lists its direct children. */
function fakeFs(paths: string[]): BundleFs {
  return {
    exists: (p) => paths.some((x) => x === p || x.startsWith(`${p}/`)),
    list: (dir) => [...new Set(paths.filter((x) => x.startsWith(`${dir}/`)).map((x) => x.slice(dir.length + 1).split("/")[0]!))],
  };
}
// Layouts as installed (checked on "ego lite.app"; Chrome is "Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app").
const EGO = ["/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Helpers/ego Helper (Renderer).app", "/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Helpers/chrome_crashpad_handler"];
const CHROME = ["/A/Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app"];
const FIREFOX = ["/A/Firefox.app/Contents/MacOS/XUL", "/A/Firefox.app/Contents/MacOS/firefox"];
const ORION = ["/A/Orion.app/Contents/MacOS/Orion", "/A/Orion.app/Contents/Frameworks/Sparkle.framework/Versions/A/Sparkle"];
const ELECTRONLESS = ["/A/Odd.app/Contents/Frameworks/Odd Framework.framework/Helpers/crashpad_handler"];

describe("bundleEngine", () => {
  test("Chromium by its renderer helper, Firefox by XUL, anything else is other", () => {
    expect(bundleEngine("/Applications/ego lite.app", fakeFs(EGO))).toBe("chromium");
    expect(bundleEngine("/A/Chrome.app", fakeFs(CHROME))).toBe("chromium");
    expect(bundleEngine("/A/Firefox.app", fakeFs(FIREFOX))).toBe("firefox");
    expect(bundleEngine("/A/Orion.app", fakeFs(ORION))).toBe("other");
    expect(bundleEngine("/A/Odd.app", fakeFs(ELECTRONLESS))).toBe("other");
    expect(bundleEngine("/A/Missing.app", fakeFs([]))).toBe("other");
  });

  test("browserResolvesNames: known ids skip the bundle; an app that cannot be found is not trusted", () => {
    expect(browserResolvesNames("org.mozilla.firefox", { findApp: () => { throw new Error("fast path expected"); } })).toBe(true);
    expect(browserResolvesNames("com.example.browser", { findApp: () => null })).toBe(false);
  });

  test.if(process.platform === "darwin" && existsSync("/Applications/ego lite.app"))("the installed ego lite bundle reads as Chromium", () => {
    expect(bundleEngine("/Applications/ego lite.app")).toBe("chromium");
    expect(bundleEngine("/Applications/Safari.app")).toBe("other");
  });
});

describe.if(process.platform === "darwin")("macDefaultBrowser", () => {
  const plist = (scheme: string, id: string) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>LSHandlers</key><array><dict><key>LSHandlerURLScheme</key><string>${scheme}</string><key>LSHandlerRoleAll</key><string>${id}</string></dict></array></dict></plist>`;
  const withHome = async (content: string | null) => {
    const home = mkdtempSync(join(tmpdir(), "ls-"));
    try {
      const dir = join(home, "Library", "Preferences", "com.apple.LaunchServices");
      mkdirSync(dir, { recursive: true });
      if (content !== null) writeFileSync(join(dir, "com.apple.launchservices.secure.plist"), content);
      return await macDefaultBrowser(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  test("reads the http handler, lowercased; Safari when none is set or the file is missing", async () => {
    expect(await withHome(plist("http", "com.Google.Chrome"))).toBe("com.google.chrome");
    expect(await withHome(plist("mailto", "com.apple.mail"))).toBe("com.apple.safari");
    expect(await withHome(null)).toBe("com.apple.safari");
  });
});

describe("tunnelAddress (web)", () => {
  test("the name while the probe is pending or passed, or the tunnel is not connected", () => {
    for (const [connected, probe] of [[true, "pending"], [true, "ok"], [false, "failed"]] as const) {
      expect(tunnelAddress("noc-1", 5859, true, connected, probe)).toEqual({ url: "http://noc-1.localhost:5859/", host: "noc-1.localhost:5859", note: null });
    }
  });

  test("127.0.0.1 with an update note when the remote does not accept the name, whatever the probe", () => {
    expect(tunnelAddress("noc-1", 5859, false, false, "pending")).toEqual({
      url: "http://127.0.0.1:5859/", host: "127.0.0.1:5859", note: "Update claude-manager on noc-1 to use noc-1.localhost. Using 127.0.0.1.",
    });
  });

  test("127.0.0.1 with a note when the probe failed on a connected tunnel", () => {
    expect(tunnelAddress("Noc 1", 5859, true, true, "failed")).toEqual({
      url: "http://127.0.0.1:5859/", host: "127.0.0.1:5859", note: "This browser can't open noc-1.localhost (Safari before macOS 26). Using 127.0.0.1.",
    });
  });
});
