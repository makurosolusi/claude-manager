import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { PRESETS_GONE, runPolicy } from "../src/commands/policy.command.ts";
import { protectCommand } from "../src/commands/protect.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { ensurePolicy, PROTECTION_LINE } from "../src/policy/policy.apply.ts";
import { policyAuditFilePath, policySnapshotPath } from "../src/policy/policy.paths.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const settings = () => join(ctx.claude, "settings.json");
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined);
const installUser = async () => {
  await install(resolveTarget("user"), await loadConfig());
  return ensurePolicy();
};
async function captured(run: () => number | Promise<number>): Promise<{ out: string; code: number }> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await run();
    return { out: log.mock.calls.map((c) => String(c[0])).join("\n"), code };
  } finally {
    log.mockRestore();
  }
}
const run = (...args: string[]) => captured(() => runPolicy(args, { env: {}, ask: () => true })); // the owner at a terminal
const protect = (...args: string[]) => captured(() => protectCommand.run(args));
const fail = async (p: () => Promise<unknown>) => {
  try {
    await p();
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return (err as CliError).message;
  }
  throw new Error("expected a CliError");
};
const snapshot = () => JSON.parse(read(policySnapshotPath())!);

describe("protect", () => {
  test("install leaves it off; each mode is one command, shown without arguments; off gives the settings back", async () => {
    expect(await installUser()).toBe(`${PROTECTION_LINE.off}\nAgents work without asking. Change it: claude-manager preset use auto`);
    const off = read(settings());
    expect((await protect()).out).toBe(PROTECTION_LINE.off);
    for (const mode of ["ask", "manager"] as const) {
      expect(await protect(mode)).toEqual({ out: PROTECTION_LINE[mode], code: 0 });
      expect((await protect()).out).toBe(PROTECTION_LINE[mode]);
      expect(snapshot().protect).toBe(mode);
      expect(read(settings())).toContain("user-prompt-submit");
      expect(read(settings())).not.toContain("permission-request");
    }
    expect(await ensurePolicy()).toBe(PROTECTION_LINE.manager); // an update keeps the owner's choice
    await protect("off");
    expect(read(settings())).toBe(off);
  });

  test("a bad mode is a usage error; without an install it says to install", async () => {
    expect(await fail(() => protect("strict"))).toContain("protect: expected ask, manager or off");
    expect(await fail(() => protect("ask", "x"))).toContain("protect: expected");
    expect(await fail(() => protect("ask"))).toContain('Run "claude-manager install --scope user"');
  });
});

describe("policy", () => {
  test("set stores one cell, default drops it, and show lists only what differs from the rule", async () => {
    await installUser();
    expect((await run("show")).out).toContain("No cells set");
    await run("set", "coder", "edit", "deny");
    await run("set", "coder", "push", "allow");
    expect(snapshot().matrix.coder).toEqual({ edit: "deny", push: "allow" });
    const { out } = await run("show");
    expect(out).toBe(`${PROTECTION_LINE.off}\n\nCells you set:\n  coder edit deny\n  coder push allow`);
    expect(JSON.parse((await run("show", "--json")).out)).toMatchObject({ protect: "off", cells: [{ row: "coder", cap: "edit", decision: "deny" }, { row: "coder", cap: "push", decision: "allow" }] });
    await run("set", "coder", "edit", "default");
    await run("set", "coder", "push", "default");
    expect((await loadConfig()).policy!.overrides).toEqual({});
    await protect("ask");
    await run("set", "coder", "push", "ask"); // equal to the rule now, and still set by hand
    expect((await run("show")).out).toContain("coder push ask");
    await run("set", "coder", "push", "default");
    expect((await run("show")).out).not.toContain("coder push");
    expect(await fail(() => run("set", "coder", "push", "sometimes"))).toContain("bad decision");
    expect(await fail(() => run("set", "ghost", "push", "ask"))).toContain('unknown policy row "ghost"');
  });

  test("presets are gone: one line, nothing written", async () => {
    await installUser();
    const before = read(settings());
    for (const p of ["balanced", "strict", "autonomous"]) expect(await run("apply", p, "--yes")).toEqual({ out: PRESETS_GONE, code: 0 });
    expect(read(settings())).toBe(before);
    expect((await loadConfig()).policy!.protect).toBe("off");
  });

  test("bad subcommand and bad arguments are usage errors", async () => {
    for (const sub of ["frobnicate", "set-flag", "set-paths", "enable"]) expect(await fail(() => run(sub))).toContain(`policy: unknown subcommand "${sub}".\n\nUsage: claude-manager policy`);
    for (const json of [[], ["--json"]]) expect(await run(...json)).toEqual(await run("show", ...json)); // policy alone = policy show
    expect(await fail(() => run("--frob"))).toContain("policy: unknown subcommand");
    expect(await fail(() => run("set", "coder"))).toContain("policy set: expected <agent> <capability> <allow|ask|deny|default>");
    expect(await fail(() => run("set", "coder", "edit", "deny"))).toContain('Run "claude-manager install"');
    expect((await run("show")).out).toContain(PROTECTION_LINE.off);
  });

  test("audit lists what was recorded, notices included", async () => {
    expect((await run("audit")).out).toContain("no policy decisions since");
    // test-only fixture events
    const line = (o: object) => `${JSON.stringify({ ts: new Date().toISOString(), session_id: "s1", agent_id: "a1", role: "coder", tool: "Bash", cap: "push", mode: "default", ...o })}\n`;
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
    writeFileSync(policyAuditFilePath(), line({ decision: "notice", rule: "notice:push" }) + line({ decision: "deny", rule: "role:coder.push" }));
    expect((await run("audit")).out).toContain("notice:push");
    expect((await run("audit", "--decision", "notice")).out).not.toContain("role:coder.push");
    expect((await run("audit", "--since", "1h", "--role", "nobody")).out).toContain("no policy decisions");
  });
});
