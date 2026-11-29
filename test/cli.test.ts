import { describe, expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { commands } from "../src/commands/commands.registry.ts";
import { INSTALL_NEXT_STEPS } from "../src/commands/install.command.ts";

export function runCli(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawnSync(["bun", "src/cli.ts", ...args], {
    env: { ...process.env, ...env },
  });
  return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

describe("cli dispatch", () => {
  test("-v and --version print version", () => {
    expect(runCli(["-v"]).out.trim()).toBe(pkg.version);
    expect(runCli(["--version"]).out.trim()).toBe(pkg.version);
  });

  test("no args and --help print usage", () => {
    for (const args of [[], ["--help"], ["-h"], ["help"]]) {
      const r = runCli(args);
      expect(r.code).toBe(0);
      expect(r.out).toContain("Usage: claude-manager <command>");
    }
  });

  test("--help groups every command and ends with where to start", () => {
    const out = runCli(["--help"]).out;
    const titles = ["Setup:", "Permissions:", "Managers:", "Analytics:", "Maintenance:"];
    const at = titles.map((t) => out.indexOf(`\n${t}\n`));
    expect(at.every((i, n) => i > 0 && (n === 0 || i > at[n - 1]!))).toBe(true); // all present, in this order
    expect(out).toContain("smart model roles and local usage analytics for Claude Code");
    expect(out.trimEnd()).toEndWith("Start here: claude-manager doctor");
    for (const c of commands) expect(out).toMatch(new RegExp(`^  ${c.name} `, "m"));
  });

  test("install's next steps make exactly one recommendation", () => {
    expect(INSTALL_NEXT_STEPS).toContain("claude-manager policy apply balanced");
    expect(INSTALL_NEXT_STEPS).toContain("claude-manager dashboard");
    expect(INSTALL_NEXT_STEPS).toContain("claude --agent manager");
    expect(INSTALL_NEXT_STEPS.match(/Recommended/g)).toHaveLength(1);
  });

  test("unknown command exits 1 with clean message", () => {
    const r = runCli(["nope"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('error: unknown command "nope"');
    expect(r.err).not.toContain("at ");
  });
});
