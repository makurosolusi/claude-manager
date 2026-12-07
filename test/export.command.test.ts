import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgentFile } from "../src/agentfile/agentfile.parse.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { cli, ownerEnv } from "./cli.capture.ts";
import { SCRIPT, SKILL_MD } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const skillDir = (name: string) => join(ctx.claude, "skills", name);

/** The owner's own agent "snap" with its own skill folder (scripts/snap.mjs holds `script`). */
async function ownAgent(script = SCRIPT(1)) {
  mkdirSync(join(skillDir("snap"), "scripts"), { recursive: true });
  writeFileSync(join(skillDir("snap"), "SKILL.md"), SKILL_MD("# Run\nUse scripts/snap.mjs\n", "snap"));
  writeFileSync(join(skillDir("snap"), "scripts", "snap.mjs"), script);
  chmodSync(join(skillDir("snap"), "scripts", "snap.mjs"), 0o755);
  await applyConfig((c) => ({
    ...c, customRoles: { ...c.customRoles, snap: { tier: "work", description: "Takes snaps", tools: ["Read", "Bash"], prompt: "You take snaps.", extra: { skills: ["snap"] } } },
  }));
}

let restore = () => {};
afterEach(() => restore());
beforeEach(async () => {
  restore = ownerEnv();
  await cli(["install"]);
});

describe("export command", () => {
  test("writes <name>.agent in the current folder and hire installs it back (round trip)", async () => {
    await ownAgent();
    const cwd = process.cwd();
    process.chdir(ctx.home);
    let out: Awaited<ReturnType<typeof cli>>;
    try {
      out = await cli(["export", "snap"]);
    } finally {
      process.chdir(cwd);
    }
    expect(out.code).toBe(0);
    expect(out.out).toContain("wrote ./snap.agent");
    const path = join(ctx.home, "snap.agent");
    const file = parseAgentFile(readFileSync(path, "utf8"));
    expect(file).toMatchObject({ name: "snap" });
    expect(file.files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/snap.mjs"]);

    const preview = await cli(["hire", path]);
    expect(preview.code).toBe(1);
    expect(preview.out).toContain("Unverified: not reviewed by any market");
    expect(preview.out).toContain("Bash [risky]");
    expect(preview.out).toContain("scripts/snap.mjs");
    expect(preview.out).toContain(`claude-manager hire ${path} --accept-code --yes`);
    expect((await loadConfig()).customRoles["snap-2"]).toBeUndefined();

    const hired = await cli(["hire", path, "--accept-code", "--yes"]);
    expect(hired.code).toBe(0);
    expect(hired.out).toContain("hired snap-2");
    expect((await loadConfig()).customRoles["snap-2"]!.origin!.ref).toBe("agent-file:snap");
  });

  test("refuses to overwrite without --force, then replaces", async () => {
    await ownAgent();
    const path = join(ctx.home, "out.agent");
    writeFileSync(path, "old");
    const refused = await cli(["export", "snap", "--out", path]);
    expect(refused.err).toContain("already exists; pass --force");
    expect(readFileSync(path, "utf8")).toBe("old");
    expect((await cli(["export", "snap", "--out", path, "--force"])).code).toBe(0);
    expect(readFileSync(path, "utf8")).toContain("claude-manager/agent");
  });

  test("a secret in the skill refuses the export with file:line and writes nothing", async () => {
    await ownAgent(`const a = 1;\nconst token = "ghp_${"a1".repeat(18)}";\n`);
    const path = join(ctx.home, "leak.agent");
    const out = await cli(["export", "snap", "--out", path]);
    expect(out.code).toBe(1);
    expect(out.err).toContain("scripts/snap.mjs:2 secret");
    expect(existsSync(path)).toBe(false);
  });

  test("an unknown agent and a missing name are refused", async () => {
    expect((await cli(["export", "ghost"])).err).toContain('agent "ghost" not found');
    expect((await cli(["export"])).err).toContain("give exactly one <name>");
  });
});
