import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { delimiter, join } from "node:path";
import { CLAUDE_BIN_CACHE_MS, checkClaudeBin, claudeKnownDirs, findClaudeBin, resolveClaudeBin, withClaudeDir } from "../src/claude/claude.bin.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { saveConfig, loadConfigSync } from "../src/config/config.store.ts";
import { childLaunch } from "../src/host/manager.spawn.ts";
import { claudeBinModule } from "../src/server/claude.bin.api.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
/** What a GUI app or a launchd service gets: no ~/.local/bin. test-only */
const GUI_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const saved = { PATH: process.env.PATH, BIN: process.env.CLAUDE_MANAGER_CLAUDE_BIN };
beforeEach(() => {
  process.env.PATH = GUI_PATH;
  delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
});
afterEach(() => {
  process.env.PATH = saved.PATH;
  if (saved.BIN === undefined) delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
  else process.env.CLAUDE_MANAGER_CLAUDE_BIN = saved.BIN;
  setSystemTime();
});

/** A fake executable at `path` printing `out` for --version. test-only */
function fake(path: string, out = "2.1.336 (Claude Code)"): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho '${out}'\n`);
  chmodSync(path, 0o755);
  return path;
}
// The Unix resolver with #!/bin/sh fakes and a ":" PATH; the Windows rules (PATHEXT, ";", .cmd) are in windows.spawn.test.ts.
const posix = posixOnly("Unix resolver rules with #!/bin/sh fakes");
const installed = () => fake(join(ctx.home, ".local", "bin", "claude")); // where the official installer puts it

posix.describe("the missing-PATH bug", () => {
  test("reproduction: claude in ~/.local/bin, PATH without it; the old lookups miss it, the resolver finds it", async () => {
    const bin = installed();
    // Before: every caller did Bun.which("claude") or spawned the bare name with the process PATH.
    expect(Bun.which("claude", { PATH: GUI_PATH })).toBeNull();
    expect(() => Bun.spawnSync(["claude", "--version"], { env: { PATH: GUI_PATH } })).toThrow(/ENOENT|not found/);
    expect(resolveClaudeBin(true)).toEqual({ path: bin, source: "known", found: true });
  });

  test("a host spawn gets the absolute path and the binary's folder on PATH, and it runs", () => {
    const bin = installed();
    resolveClaudeBin(true);
    const { cmd, env } = childLaunch({ claudeBin: ["claude"], id: "11111111-2222-4333-8444-555555555555", agent: "manager", mode: "new", mcpConfig: "/m.json", env: { PATH: GUI_PATH } });
    expect(cmd[0]).toBe(bin);
    expect(env.PATH!.split(delimiter)[0]).toBe(join(ctx.home, ".local", "bin"));
    expect(env.CLAUDE_MANAGER_HOST_AGENT).toBe("manager");
    expect(Bun.spawnSync([cmd[0]!, "--version"], { env: { PATH: GUI_PATH } }).stdout.toString()).toContain("Claude Code");
  });

  test("a Claude installed after a miss is used by the next lookup, with no restart; a found one is reused for the cache time", () => {
    expect(resolveClaudeBin().found).toBe(false);
    const bin = installed();
    expect(resolveClaudeBin()).toMatchObject({ path: bin, found: true }); // a miss is never cached
    const other = fake(join(ctx.home, ".claude", "local", "claude"));
    rmSync(bin);
    expect(resolveClaudeBin().path).toBe(bin); // reused
    setSystemTime(new Date(Date.now() + CLAUDE_BIN_CACHE_MS + 1));
    expect(resolveClaudeBin().path).toBe(other);
  });
});

posix.describe("resolver order", () => {
  test("config, then CLAUDE_MANAGER_CLAUDE_BIN, then PATH, then the known folders", () => {
    const home = ctx.home;
    const known = installed();
    const onPath = fake(join(home, "p", "claude"));
    const viaEnv = fake(join(home, "e", "claude"));
    const custom = fake(join(home, "c", "claude"));
    const env = { PATH: `${GUI_PATH}:${join(home, "p")}`, CLAUDE_MANAGER_CLAUDE_BIN: viaEnv };
    expect(findClaudeBin({ claudePath: custom, env, home })).toEqual({ path: custom, source: "config", found: true });
    expect(findClaudeBin({ env, home })).toEqual({ path: viaEnv, source: "env", found: true });
    expect(findClaudeBin({ env: { PATH: env.PATH }, home })).toEqual({ path: onPath, source: "path", found: true });
    expect(findClaudeBin({ env: { PATH: GUI_PATH }, home })).toEqual({ path: known, source: "known", found: true });
  });

  test("a broken explicit choice is reported, never swapped for another install", () => {
    installed();
    const gone = join(ctx.home, "nope", "claude");
    expect(findClaudeBin({ claudePath: gone, env: { PATH: GUI_PATH }, home: ctx.home })).toEqual({ path: gone, source: "config", found: false });
    expect(findClaudeBin({ env: { PATH: GUI_PATH, CLAUDE_MANAGER_CLAUDE_BIN: gone }, home: ctx.home })).toMatchObject({ path: gone, source: "env", found: false });
  });

  test("nothing anywhere: the bare name, not found", () => {
    expect(findClaudeBin({ env: { PATH: GUI_PATH }, home: ctx.home })).toEqual({ path: "claude", source: null, found: false });
  });

  test("the known folders include the installers' places and the npm prefix", () => {
    expect(claudeKnownDirs({ npm_config_prefix: "/n" }, "/h")).toEqual(["/h/.local/bin", "/h/.claude/local", "/opt/homebrew/bin", "/usr/local/bin", "/n/bin"]);
  });

  test("a malformed config.json is warned about and reads as no custom path", () => {
    const known = installed();
    mkdirSync(join(ctx.home, ".claude-manager"), { recursive: true });
    writeFileSync(join(ctx.home, ".claude-manager", "config.json"), "{ not json");
    const errs: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((m: string) => void errs.push(m));
    try {
      expect(resolveClaudeBin(true)).toMatchObject({ path: known, source: "known" });
    } finally {
      spy.mockRestore();
    }
    expect(errs[0]).toContain("config.json is unreadable");
  });

  test("a child's PATH gets a known folder first and a custom folder last", () => {
    expect(withClaudeDir(join(ctx.home, ".local", "bin", "claude"), { PATH: "/usr/bin" }).PATH).toBe(`${join(ctx.home, ".local", "bin")}:/usr/bin`);
    expect(withClaudeDir("/opt/tools/claude", { PATH: "/usr/bin" }).PATH).toBe("/usr/bin:/opt/tools");
    expect(withClaudeDir("/usr/bin/claude", { PATH: "/usr/bin" }).PATH).toBe("/usr/bin");
  });

  test("a custom path saved in config.json applies at the next resolution", async () => {
    installed();
    const custom = fake(join(ctx.home, "c", "claude"));
    await saveConfig({ ...loadConfigSync(), claudePath: custom });
    expect(resolveClaudeBin()).toMatchObject({ path: custom, source: "config" });
  });
});

posix.describe("checkClaudeBin", () => {
  test("accepts Claude Code and returns its version", async () => {
    expect(await checkClaudeBin(installed())).toBe("2.1.336");
  });
  test("refuses a relative path, a missing file, a folder and a program that is not Claude Code", async () => {
    await expect(checkClaudeBin("claude")).rejects.toThrow("full path");
    await expect(checkClaudeBin(join(ctx.home, "none"))).rejects.toThrow("no program there");
    await expect(checkClaudeBin(ctx.home)).rejects.toThrow("no program there");
    await expect(checkClaudeBin(fake(join(ctx.home, "x", "other"), "1.0.0"))).rejects.toThrow("is not Claude Code");
    await expect(checkClaudeBin("/bin/echo")).rejects.toThrow("is not Claude Code");
  });
});

posix.describe("PUT /api/claude/binary", () => {
  const db = new Database(":memory:");
  const put = (body: unknown, o: { origin?: string; session?: typeof RW } = {}) =>
    claudeBinModule.write(new Request(`${BASE}/api/claude/binary`, {
      method: "PUT", headers: { origin: o.origin ?? BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body),
    }), db, "/api/claude/binary", o.session ?? RW, PORT) as Promise<Response>;

  test("read-only and another device are refused; nothing is saved", async () => {
    const custom = fake(join(ctx.home, "c", "claude"));
    expect((await put({ path: custom }, { session: RO })).status).toBe(403);
    const phone = await put({ path: custom }, { session: { ...RW, access: { hosts: ["box.lan"], origins: ["http://box.lan:5761"] } as never }, origin: "http://box.lan:5761" });
    expect(phone.status).toBe(403);
    expect(((await phone.json()) as { code: string }).code).toBe("local-only");
    expect(loadConfigSync().claudePath).toBeUndefined();
  });

  test("a path that is not Claude Code is a 400 and nothing is saved", async () => {
    const res = await put({ path: "/bin/echo" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("not-claude");
    expect((await put({ path: 42 })).status).toBe(400);
    expect(loadConfigSync().claudePath).toBeUndefined();
  });

  test("a valid path is saved and found; null resets to automatic", async () => {
    const custom = fake(join(ctx.home, "c", "claude"));
    const res = await put({ path: custom });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ found: true, path: custom, source: "config", version: "2.1.336", custom: true, local: true });
    expect(loadConfigSync().claudePath).toBe(custom);
    expect(await (await put({ path: null })).json()).toMatchObject({ found: false, custom: false });
    expect(loadConfigSync().claudePath).toBeUndefined();
  });

  test("privacy mode masks the path and the problem; a PUT error too", async () => {
    const outside = fake(join(ctx.home, "..", `cm-outside-${process.pid}`, "claude"));
    setPrivacy(true);
    try {
      const ok = (await (await put({ path: outside })).json()) as { path: string };
      expect(ok.path).toMatch(/^\[path [0-9a-f]{8}\]$/);
      const bad = (await (await put({ path: "/opt/nowhere/claude" })).json()) as { error: string };
      expect(bad.error).not.toContain("/opt/nowhere");
      await saveConfig({ ...loadConfigSync(), claudePath: join(ctx.home, "gone", "claude") });
      const view = (await (await claudeBinModule.read(db, new URL(`${BASE}/api/claude/binary`), undefined, RW, PORT) as Response).json()) as { path: string; problem: string };
      expect([view.path, view.problem]).toEqual(["~/gone/claude", "~/gone/claude: no program there (missing, a folder, or not executable)"]);
    } finally {
      setPrivacy(false);
      rmSync(join(outside, ".."), { recursive: true, force: true });
    }
  });

  test("GET hides the path from another device", async () => {
    installed();
    const res = (await claudeBinModule.read(db, new URL("http://box.lan:5761/api/claude/binary"), new Request("http://box.lan:5761/api/claude/binary", { headers: { origin: "http://box.lan:5761" } }), RW, PORT)) as Response;
    expect(await res.json()).toMatchObject({ found: true, path: null, local: false, version: "2.1.336" });
  });
});

describe("Claude Code location text", () => {
  const view = { found: true, path: "/h/.local/bin/claude", source: "known" as const, version: "2.1.336", problem: null, custom: false, local: true };
  test("says where it was detected, the version and how; not found asks to install or set it", async () => {
    const { locationText, NOT_FOUND_TEXT } = await import("../src/web/components/claude.location.tsx");
    expect(locationText(view)).toBe("Detected at /h/.local/bin/claude · version 2.1.336 (from its install folder)");
    expect(locationText({ ...view, found: false, path: null, source: null, version: null })).toBe(NOT_FOUND_TEXT);
    expect(locationText({ ...view, found: false, source: "config", custom: true, path: "/x/claude" })).toContain("The custom path /x/claude has no program");
  });
});
