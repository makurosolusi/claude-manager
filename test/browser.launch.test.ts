import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTOMATION_FLAG, buildLaunchArgs, chromeUserAgent, ensureLaunchConfig, HEADLESS_SCREEN, HEADLESS_WINDOW, launchEnv, LEAN_FLAGS, LONGEST_SOCKET_NAME, MAX_SOCKET_PATH_BYTES, runtimeDir, shortRuntimeDir, SOCKET_DIR_ENV, socketFits, stealthOf, STREAM_SIZE_ENV } from "../src/browser/browser.launch.ts";
import { sessionId } from "../src/browser/browser.paths.ts";
import type { ChromeInfo } from "../src/browser/browser.types.ts";

const chrome: ChromeInfo = { path: "/opt/chrome", version: "131.0.6778.86", major: 131 }; // test-only
const base = { session: "b-abc-1", profileDir: "/p/admin", chrome, platform: "darwin" };

const argsOf = (argv: string[]) => argv[argv.indexOf("--args") + 1]!.split("\n");

describe("buildLaunchArgs", () => {
  test("headless: real Chrome, automation flag, native UA, window size and screen info inside --args", () => {
    const argv = buildLaunchArgs(base);
    expect(argv.slice(0, 2)).toEqual(["--config", ensureLaunchConfig()]);
    expect(argv.slice(2, 4)).toEqual(["--executable-path", "/opt/chrome"]);
    expect(argsOf(argv)).toEqual([
      AUTOMATION_FLAG,
      "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "--window-size=1440,900",
      "--screen-info={0,0 1440x900 workAreaTop=25}",
      "--disable-extensions",
      "--disable-component-extensions-with-background-pages",
      "--disable-features=Translate,SpareRendererForSitePerProcess",
      "--mute-audio",
    ]);
    expect(HEADLESS_SCREEN).toBe("--screen-info={0,0 1440x900 workAreaTop=25}");
    expect(argv.slice(-4)).toEqual(["--profile", "/p/admin", "--session", "b-abc-1"]);
    expect(argv).not.toContain("--headed");
  });
  test("never passes agent-browser's own --user-agent and never says Headless", () => {
    const argv = buildLaunchArgs(base);
    expect(argv).not.toContain("--user-agent");
    expect(argv.join(" ")).not.toContain("Headless");
  });
  test("headed login adds --headed and leaves UA, window size and screen to the real window", () => {
    const argv = buildLaunchArgs({ ...base, headed: true });
    expect(argv).toContain("--headed");
    expect(argsOf(argv)).toEqual([AUTOMATION_FLAG]);
  });
  test("the owner's own browser keeps its sound; an agent's is muted even without a found Chrome", () => {
    expect(argsOf(buildLaunchArgs({ ...base, startedBy: "owner" }))).not.toContain("--mute-audio");
    expect(argsOf(buildLaunchArgs({ ...base, chrome: null }))).toContain("--mute-audio");
  });
  test("only the video session is muted although the owner's, and may start its sound without a click", () => {
    const args = argsOf(buildLaunchArgs({ ...base, startedBy: "owner", video: true }));
    expect(args).toContain("--autoplay-policy=no-user-gesture-required");
    expect(args).toContain("--mute-audio");
    for (const other of [base, { ...base, startedBy: "owner" as const }]) expect(argsOf(buildLaunchArgs(other))).not.toContain("--autoplay-policy");
  });
  test("every windowless browser is lean, with one --disable-features that keeps agent-browser's Translate", () => {
    for (const o of [base, { ...base, startedBy: "owner" as const }, { ...base, startedBy: "owner" as const, video: true, blockAds: true }]) {
      const args = argsOf(buildLaunchArgs(o));
      for (const flag of LEAN_FLAGS) expect(args.filter((a) => a === flag)).toHaveLength(1);
      expect(args.filter((a) => a.startsWith("--disable-features"))).toEqual(["--disable-features=Translate,SpareRendererForSitePerProcess"]);
    }
  });
  test("no Chrome: no executable path or UA, stealth off", () => {
    const argv = buildLaunchArgs({ ...base, chrome: null });
    expect(argv).not.toContain("--executable-path");
    expect(argsOf(argv)).toEqual([AUTOMATION_FLAG, ...LEAN_FLAGS, "--mute-audio"]);
    expect(stealthOf(null)).toBe("off");
    expect(stealthOf(chrome)).toBe("on");
  });
  test("UA follows the found version; Linux says x86_64 on every CPU (Chromium GetUnifiedPlatform)", () => {
    expect(chromeUserAgent({ ...chrome, major: 140 }, "linux")).toBe("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
    expect(chromeUserAgent(chrome, "linux")).not.toContain("aarch64");
  });
});

describe("launch isolation", () => {
  test("launchEnv drops every AGENT_BROWSER_* variable and keeps the rest, then sets our runtime dir and stream size", () => {
    const env = launchEnv({ AGENT_BROWSER_USER_AGENT: "x", AGENT_BROWSER_HEADED: "1", AGENT_BROWSER_CONFIG: "/evil", AGENT_BROWSER_ARGS: "--a", AGENT_BROWSER_STREAM_MAX_WIDTH: "320", PATH: "/bin", HOME: "/h", UNSET: undefined });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", [SOCKET_DIR_ENV]: runtimeDir(), AGENT_BROWSER_STREAM_MAX_WIDTH: "1440", AGENT_BROWSER_STREAM_MAX_HEIGHT: "900", AGENT_BROWSER_DEFAULT_TIMEOUT: "25000" });
    expect(launchEnv({ AGENT_BROWSER_DEFAULT_TIMEOUT: "9" }, 5000).AGENT_BROWSER_DEFAULT_TIMEOUT).toBe("5000");
    expect<string>(STREAM_SIZE_ENV.AGENT_BROWSER_STREAM_MAX_WIDTH).toBe(HEADLESS_WINDOW.split("=")[1]!.split(",")[0]!); // 1:1 with the window
    expect(socketFits(runtimeDir())).toBe(true);
    expect(launchEnv({ [SOCKET_DIR_ENV]: "/elsewhere", XDG_RUNTIME_DIR: "/x" })[SOCKET_DIR_ENV]).toBe(runtimeDir());
  });
  test("--config points at our own empty config, which exists", () => {
    const argv = buildLaunchArgs(base);
    const path = argv[argv.indexOf("--config") + 1]!;
    expect(existsSync(ensureLaunchConfig())).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
  });
});

describe("runtimeDir socket length", () => {
  const savedHome = process.env.CLAUDE_MANAGER_HOME;
  const made: string[] = [];
  const useHome = (dir: string) => {
    process.env.CLAUDE_MANAGER_HOME = dir;
    return runtimeDir();
  };
  const longHome = `/private/tmp/claude/${"long-home-".repeat(8)}/.claude-manager`; // test-only, never created
  afterEach(() => {
    process.env.CLAUDE_MANAGER_HOME = savedHome;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("the longest socket name comes from the real session id code", () => {
    expect(LONGEST_SOCKET_NAME.startsWith(sessionId("abcdefgh", 1).slice(0, 2))).toBe(true);
    expect(LONGEST_SOCKET_NAME.length).toBeGreaterThanOrEqual(`${sessionId("abcdefgh", 99)}.sock`.length);
  });
  test("a normal home keeps <appDir>/browser/run", () => {
    expect(useHome("/h/.claude-manager")).toBe(join("/h/.claude-manager", "browser", "run"));
  });
  test("a long home gives a short private dir under /tmp that fits the socket limit", () => {
    expect(socketFits(join(longHome, "browser", "run"))).toBe(false);
    const dir = useHome(longHome);
    made.push(dir);
    expect(dir).toMatch(/^\/tmp\/cm-[0-9a-f]{8}$/);
    expect(Buffer.byteLength(join(dir, LONGEST_SOCKET_NAME))).toBeLessThanOrEqual(MAX_SOCKET_PATH_BYTES);
    const st = statSync(dir);
    expect(st.isDirectory()).toBe(true);
    expect(st.mode & 0o777).toBe(0o700);
    expect(st.uid).toBe(process.getuid!());
  });
  test("the same home always maps to the same dir, another home to another", () => {
    const a = useHome(longHome);
    made.push(a);
    expect(useHome(longHome)).toBe(a);
    const b = useHome(`${longHome}-2`);
    made.push(b);
    expect(b).not.toBe(a);
  });
  test("refuses a short dir that is not a directory", () => {
    process.env.CLAUDE_MANAGER_HOME = longHome;
    const path = shortRuntimeDir();
    made.push(path);
    writeFileSync(path, "x");
    expect(() => runtimeDir()).toThrow(/not a directory owned by/);
  });
});
