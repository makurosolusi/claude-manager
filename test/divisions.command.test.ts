import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { run } from "../src/cli.ts";
import { ROSTER_MAX } from "../src/config/config.divisions.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const agent = (name: string) => join(ctx.claude, "agents", `${name}.md`);

/** Runs the CLI and returns what it printed. */
async function cm(...argv: string[]): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await run(argv);
  } finally {
    console.log = log;
  }
  return lines.join("\n");
}
const fails = async (...argv: string[]): Promise<string> => {
  try {
    await cm(...argv);
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return (err as CliError).message;
  }
  throw new Error("expected a CliError");
};

describe("divisions command", () => {
  test("list shows the implicit Default first, without any config", async () => {
    const out = await cm("divisions");
    expect(out).toContain("default  Default (implicit)");
    expect(out).toContain("agent: manager");
  });

  test("add --template frontend writes frontend-manager.md and lists the roster", async () => {
    await cm("install");
    const out = await cm("divisions", "add", "frontend", "--template", "frontend");
    expect(out).toContain("added division frontend");
    expect(readFileSync(agent("frontend-manager"), "utf8")).toContain("Agent(architect, coder, tester, reviewer, writer, Explore)");
    const list = await cm("divisions", "list");
    expect(list).toContain("frontend  Frontend  6/30 agents  agent: frontend-manager");
    expect(list).toContain("roster: architect, coder, tester, reviewer, writer, Explore");
  });

  test("security template prints the slots to hire", async () => {
    const out = await cm("divisions", "add", "sec", "--template", "security");
    expect(out).toContain("hire to fill: pentester, detection-engineer, incident-responder, purple-coordinator, compliance-auditor");
  });

  test("assign past the warning prints a warning; past the maximum is refused and nothing is saved", async () => {
    const roles = Object.fromEntries(Array.from({ length: ROSTER_MAX + 1 }, (_, i) => [`a${i + 1}`, { tier: "work" as const, description: "x", tools: ["Read"] }]));
    await saveConfig({ ...(await loadConfig()), customRoles: roles });
    await cm("divisions", "add", "big");
    const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `a${from + i}`);
    expect(await cm("divisions", "assign", "big", ...names(1, 16))).toContain("warning: division \"big\" has 16 agents");
    await cm("divisions", "assign", "big", ...names(17, ROSTER_MAX));
    expect(await fails("divisions", "assign", "big", `a${ROSTER_MAX + 1}`)).toContain(`the limit is ${ROSTER_MAX}`);
    expect((await loadConfig()).divisions!.list[0]!.roster).toHaveLength(ROSTER_MAX);
  });

  test("unknown ids and agents are errors that say what exists", async () => {
    expect(await fails("divisions", "assign", "ghost", "coder")).toContain("Divisions: default");
    await cm("divisions", "add", "docs", "--template", "docs");
    expect(await fails("divisions", "assign", "docs", "nobody")).toContain("not in the pool: nobody");
    expect(await fails("divisions", "rm", "default")).toContain("cannot be deleted");
    expect(await fails("divisions", "add", "default")).toContain("reserved");
  });

  test("rm deletes the unedited manager file; an edited one is kept and reported", async () => {
    await cm("install");
    await cm("divisions", "add", "docs", "--template", "docs");
    await cm("divisions", "add", "ops", "--template", "ops-release");
    await cm("divisions", "rm", "docs");
    expect(existsSync(agent("docs-manager"))).toBe(false);
    writeFileSync(agent("ops-manager"), `${readFileSync(agent("ops-manager"), "utf8")}\nedited\n`);
    const out = await cm("divisions", "rm", "ops");
    expect(out).toContain(`kept ${agent("ops-manager")}`);
    expect(existsSync(agent("ops-manager"))).toBe(true);
  });

  test("default <id> --project stores a normalized project default; edit --scope sets and clears text", async () => {
    await cm("divisions", "add", "docs", "--template", "docs");
    const app = join(ctx.home, "work", "app");
    const out = await cm("divisions", "default", "docs", "--project", `${app}/`);
    expect(out).toContain("Sessions you start there from now on run as docs-manager");
    expect((await loadConfig()).divisions!.projectDefaults).toEqual({ [app]: "docs" });
    expect(await cm("divisions", "list")).toContain(`default for ${app}: docs`);
    await cm("divisions", "edit", "docs", "--scope", "staging only");
    expect((await loadConfig()).divisions!.list[0]!.scope).toBe("staging only");
    await cm("divisions", "edit", "docs", "--scope", "");
    expect((await loadConfig()).divisions!.list[0]!.scope).toBeUndefined();
  });
});
