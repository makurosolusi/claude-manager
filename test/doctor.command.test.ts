import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkClaude, checkDesktop, claudeVersionOnce } from "../src/commands/doctor.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import type { DesktopStatus } from "../src/desktop/desktop.types.ts";
import { installFakes } from "./secrets.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly, scriptBin } from "./test.platform.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

const ctx = useTempHome();

/** A stub `claude` (never the real one) that appends a line to `calls` each time it runs; `bin` is the path to spawn. */
async function stubClaude(): Promise<{ dir: string; calls: string; bin: string }> {
  const dir = join(ctx.home, "stub");
  const calls = join(ctx.home, "claude-calls");
  mkdirSync(dir, { recursive: true });
  const bin = await scriptBin(join(dir, "claude"), `require("node:fs").appendFileSync(${JSON.stringify(calls)}, "run\\n");\nconsole.log("2.1.332 (Claude Code)");\n`);
  writeFileSync(calls, "");
  return { dir, calls, bin };
}

const runs = (calls: string) => readFileSync(calls, "utf8").split("\n").filter(Boolean).length;

test("claude --version is spawned once however many checks ask", async () => {
  const { calls, bin } = await stubClaude();
  const version = claudeVersionOnce(bin);
  const v = "2.1.332 (Claude Code)";
  expect(await Promise.all([version(), version(), version()])).toEqual([v, v, v]);
  expect(runs(calls)).toBe(1);
  expect(await checkClaude(version)).toEqual({ ok: true, label: "claude 2.1.332 (Claude Code)" });
  expect((await checkClaude(claudeVersionOnce(null))).ok).toBe(false);
}, 60_000); // Windows compiles the stub

test("the Desktop line: nothing when off; else version and permissions, or the problem and its fix", async () => {
  const status = (ax: boolean, screen: boolean) => async () => ({ grants: { ax, screen } }) as DesktopStatus;
  const down = async (): Promise<DesktopStatus> => { throw new Error("the dashboard is not running"); };
  const off = await loadConfig();
  const v = async () => "aaaaaaaaaaaa";
  const line = async (read: () => Promise<DesktopStatus>, installed: string | null) => (await checkDesktop({ ...off, desktop: { enabled: true } }, read, () => installed, v))[0]!;
  expect(await checkDesktop(off, status(true, true))).toEqual([]);
  expect(await line(status(true, true), "aaaaaaaaaaaa")).toEqual({ ok: true, label: `${DESKTOP_NAME}: on, helper aaaaaaaaaaaa, Accessibility yes, Screen Recording yes` });
  expect(await line(status(true, false), "aaaaaaaaaaaa")).toEqual({ ok: "warn", label: "Hands-free: on, helper aaaaaaaaaaaa, Accessibility yes, Screen Recording no. Fix: open the dashboard's Hands-free page and follow the permission steps" });
  expect((await line(status(true, true), null)).label).toContain("helper app is missing. Fix:");
  expect(await line(status(true, true), "old")).toEqual({ ok: true, label: `${DESKTOP_NAME}: An older helper is still running; it is replaced by itself as soon as no question is open.` });
  const older = await checkDesktop({ ...off, desktop: { enabled: true } }, status(true, false), () => "old", v);
  expect(older.map((c) => c.ok)).toEqual([true, "warn"]); // a missing permission is still told
  expect((await line(down, "aaaaaaaaaaaa")).label).toContain("permissions unknown (the dashboard is not running). Fix");
});

/** Runs `doctor` against a stub claude, an empty `ps` and the fake secret tools; `display` is the X11 DISPLAY the child sees (none = headless Linux). */
async function runDoctor(display?: string) {
  const { dir, calls } = await stubClaude();
  // doctor adds a "Leftover processes" section when the host runs a QA browser; an empty `ps` keeps this test off the machine's process list.
  writeFileSync(join(dir, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  // The stub's `#!/usr/bin/env bun` needs a `bun` on this narrow PATH; the npm package names its binary `bun.exe`.
  symlinkSync(process.execPath, join(dir, "bun"));
  // the secret store probe must hit the fake `security` / `secret-tool`, never the real keychain
  const fakes = installFakes(join(ctx.home, "fakes"));
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: ctx.home, CLAUDE_CONFIG_DIR: ctx.claude, CLAUDE_MANAGER_HOME: ctx.app,
    PATH: `${join(ctx.home, "fakes", "bin")}:${dir}:${dirname(process.execPath)}:/usr/bin:/bin`,
    DISPLAY: display, WAYLAND_DISPLAY: undefined, // a runner without a display would pick the file store, not the fake secret-tool
  };
  fakes.restore();
  const proc = Bun.spawnSync([process.execPath, "src/cli.ts", "doctor"], { env, timeout: 30_000 });
  return { out: proc.stdout.toString(), calls, fakes };
}

// A #!/bin/sh `ps` and a ":" PATH; the Windows doctor runs in windows.smoke.test.ts.
posixOnly("a #!/bin/sh ps stub").test("doctor prints sections, ends every warn/FAIL with a Fix, and spawns claude twice (version, auth status)", async () => {
  const { out, calls, fakes } = await runDoctor(":0");
  expect(out.split("\n").filter((l) => /^\S/.test(l))).toEqual(["Claude Code", "Install", "Model routing", "Protection", "Manager host", "Secrets", "Smart", "Brain", "Browser", ...(process.platform === "linux" ? ["Server"] : [])]); // "Server" is Linux-only (doctor.machine.ts)
  expect(out).toMatch(/^ {2}ok {4}secret store: .* \(write, read and delete work\)$/m);
  expect(readFileSync(fakes.log, "utf8")).toContain("claude-manager-doctor-probe");
  const flagged = out.split("\n").filter((l) => /^ {2}(warn|FAIL)/.test(l));
  expect(flagged.length).toBeGreaterThan(0); // not installed, no policy
  for (const line of flagged) expect(line).toMatch(/Fix: /);
  expect(out).toContain('not installed yet. Fix: run "claude-manager install"');
  expect(runs(calls)).toBe(2); // `--version` once, `auth status` once
});

// No DISPLAY on Linux (a VPS, a CI runner): the doctor probe writes to the file store and never calls secret-tool.
posixOnly("a #!/bin/sh ps stub").test("doctor on headless Linux probes the file store, not the keyring", async () => {
  if (process.platform !== "linux") return;
  const { out, fakes } = await runDoctor();
  expect(out).toMatch(/^ {2}ok {4}secret store: files under ~\/\.claude-manager\/secrets \(mode 600\) \(write, read and delete work\)$/m);
  expect(existsSync(fakes.log) ? readFileSync(fakes.log, "utf8") : "").not.toContain("claude-manager-doctor-probe");
});
