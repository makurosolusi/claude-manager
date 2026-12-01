import { afterEach, expect, test } from "bun:test";
import { userInfo } from "node:os";
import { join } from "node:path";
import { appDir, assertNotRealHome, claudeDir } from "../src/app.paths.ts";

// The preload (bunfig.toml) keeps every test away from the owner's live state: real ~/.claude-manager, ~/.claude, dashboard.

const real = userInfo().homedir;
const saved = { HOME: process.env.HOME, CLAUDE_MANAGER_HOME: process.env.CLAUDE_MANAGER_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
afterEach(() => Object.assign(process.env, saved));

test("the preload put the app and Claude dirs outside the real home", () => {
  expect(() => assertNotRealHome(appDir())).not.toThrow();
  expect(() => assertNotRealHome(claudeDir())).not.toThrow();
});

test("a path into the real ~/.claude-manager or ~/.claude throws under test, even with HOME pointing there", () => {
  process.env.HOME = real;
  delete process.env.CLAUDE_MANAGER_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  expect(() => appDir()).toThrow("refusing");
  expect(() => claudeDir()).toThrow("refusing");
  expect(() => assertNotRealHome(join(real, ".claude-manager", "config.json"))).toThrow("refusing");
  expect(assertNotRealHome(join(real, ".claude-managerx"))).toBe(join(real, ".claude-managerx")); // a sibling name is fine
});

test("fetch to the owner's dashboard port is refused", async () => {
  await expect(fetch("http://127.0.0.1:5757/api/session")).rejects.toThrow("owner's dashboard");
  await expect(fetch("http://localhost:5757/api/policy/presets/undo", { method: "POST" })).rejects.toThrow("owner's dashboard");
});
