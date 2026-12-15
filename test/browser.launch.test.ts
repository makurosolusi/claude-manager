import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { AUTOMATION_FLAG, buildLaunchArgs, chromeUserAgent, ensureLaunchConfig, HEADLESS_SCREEN, HEADLESS_WINDOW, launchEnv, runtimeDir, SOCKET_DIR_ENV, stealthOf, STREAM_SIZE_ENV } from "../src/browser/browser.launch.ts";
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
  test("no Chrome: no executable path or UA, stealth off", () => {
    const argv = buildLaunchArgs({ ...base, chrome: null });
    expect(argv).not.toContain("--executable-path");
    expect(argsOf(argv)).toEqual([AUTOMATION_FLAG]);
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
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", [SOCKET_DIR_ENV]: runtimeDir(), AGENT_BROWSER_STREAM_MAX_WIDTH: "1440", AGENT_BROWSER_STREAM_MAX_HEIGHT: "900" });
    expect<string>(STREAM_SIZE_ENV.AGENT_BROWSER_STREAM_MAX_WIDTH).toBe(HEADLESS_WINDOW.split("=")[1]!.split(",")[0]!); // 1:1 with the window
    expect(runtimeDir()).toMatch(/browser[\\/]run$/);
    expect(launchEnv({ [SOCKET_DIR_ENV]: "/elsewhere", XDG_RUNTIME_DIR: "/x" })[SOCKET_DIR_ENV]).toBe(runtimeDir());
  });
  test("--config points at our own empty config, which exists", () => {
    const argv = buildLaunchArgs(base);
    const path = argv[argv.indexOf("--config") + 1]!;
    expect(existsSync(ensureLaunchConfig())).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
  });
});
