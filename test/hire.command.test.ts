import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { AUDITOR, setupPlugin } from "./hire.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);

async function cli(argv: string[]): Promise<{ code: number; out: string; err?: string }> {
  const log = console.log;
  const lines: string[] = [];
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    return { code: await run(argv), out: lines.join("\n") };
  } catch (err) {
    return { code: 1, out: lines.join("\n"), err: (err as Error).message };
  } finally {
    console.log = log;
  }
}

beforeEach(async () => {
  await cli(["install"]);
  setupPlugin(ctx.claude, "p", { "auditor.md": AUDITOR });
});

describe("hire and fire commands", () => {
  test("hire --yes copies the agent, names what was not copied, and fire removes config, file and nothing else", async () => {
    const hired = await cli(["hire", "p:auditor", "--yes"]);
    expect(hired.code).toBe(0);
    expect(hired.out).toContain("hired p-auditor");
    expect(hired.out).toContain("not copied: hooks, mcpServers, permissionMode, weird (unknown)");
    expect(existsSync(agentFile("p-auditor"))).toBe(true);
    expect((await loadConfig()).customRoles["p-auditor"]!.origin!.ref).toBe("p:auditor");

    const fired = await cli(["fire", "p-auditor", "--yes"]);
    expect(fired.code).toBe(0);
    expect((await loadConfig()).customRoles["p-auditor"]).toBeUndefined();
    expect(existsSync(agentFile("p-auditor"))).toBe(false);
    expect(existsSync(agentFile("coder"))).toBe(true);
  });
  test("--as names the copy; a taken name is refused", async () => {
    expect((await cli(["hire", "p:auditor", "--as", "sentinel", "--yes"])).code).toBe(0);
    expect(existsSync(agentFile("sentinel"))).toBe(true);
    const clash = await cli(["hire", "p:auditor", "--as", "coder", "--yes"]);
    expect(clash.err).toContain("already hired as");
  });
  test("without --yes and without a terminal it refuses and changes nothing", async () => {
    const res = await cli(["hire", "p:auditor"]);
    expect(res.err).toContain("pass --yes");
    expect(res.out).toContain('Hire p:auditor as "p-auditor"');
    expect((await loadConfig()).customRoles["p-auditor"]).toBeUndefined();
  });
  test("firing a preset is refused with a hint, a missing name is not found", async () => {
    expect((await cli(["fire", "coder", "--yes"])).err).toContain("presets can't be deleted");
    expect(existsSync(agentFile("coder"))).toBe(true);
    expect((await cli(["fire", "ghost", "--yes"])).err).toContain("not found");
  });
  test("a bad ref is a usage error", async () => {
    expect((await cli(["hire"])).err).toContain("Usage:");
    expect((await cli(["hire", "nonsense", "--yes"])).err).toContain("ref:");
  });
});
