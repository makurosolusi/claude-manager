import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportAgentFile } from "../src/agentfile/agentfile.export.ts";
import { agentFileBuild, planAgentFile } from "../src/agentfile/agentfile.install.ts";
import { parseAgentFile } from "../src/agentfile/agentfile.parse.ts";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { V1_FILES } from "./agentfile.fixture.ts";
import { AGENT, BUNDLE_ID, SCRIPT, SKILL_MD, bundleMarket } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let fake = bundleMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-07T10:00:00Z"), who: { username: "tester-xyz", hostname: "box-xyz", home: ctx.home } });

/** The owner's own agent "snap" with its own skill folder (scripts/snap.mjs holds `script`). */
async function ownAgent(script = SCRIPT(1)) {
  const dir = join(ctx.claude, "skills", "snap");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), SKILL_MD("# Run\nUse scripts/snap.mjs\n", "snap"));
  writeFileSync(join(dir, "scripts", "snap.mjs"), script);
  chmodSync(join(dir, "scripts", "snap.mjs"), 0o755);
  await applyConfig((c) => ({
    ...c, customRoles: { ...c.customRoles, snap: { tier: "work", description: "Takes snaps", tools: ["Read", "Bash"], prompt: "You take snaps.", extra: { skills: ["snap"] } } },
  }));
}

beforeEach(async () => {
  fake = bundleMarket();
  await fake.publish("1.0.0", V1_FILES);
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
});

describe("exportAgentFile", () => {
  test("an own agent with a skill exports unsigned and installs elsewhere", async () => {
    await ownAgent();
    const out = await exportAgentFile(await loadConfig(), "snap", deps());
    expect(out.filename).toBe("snap.agent");
    expect(out.text.endsWith("}\n")).toBe(true);
    const file = parseAgentFile(out.text);
    expect(file).toMatchObject({ name: "snap", exportedAt: "2026-12-07T10:00:00.000Z" });
    expect(file.market).toBeUndefined();
    expect(file.agent.content).toContain("skills:\n  - snap");
    expect(file.files.map((f) => [f.path, f.mode])).toEqual([["SKILL.md", "0644"], ["scripts/snap.mjs", process.platform === "win32" ? "0644" : "0755"]]);
    // Here "snap" is taken by the original, so the receiver's copy is snap-2.
    const p = await planAgentFile(out.text);
    expect(p).toMatchObject({ kind: "file-hire", name: "snap-2" });
    await applyConfig(agentFileBuild(p, { acceptCode: true }).build);
    expect((await loadConfig()).customRoles["snap-2"]!.origin!.ref).toBe("agent-file:snap");
  });

  test("preloaded skills with another name are not bundled and are listed in the note", async () => {
    await ownAgent();
    await applyConfig((c) => ({ ...c, customRoles: { ...c.customRoles, snap: { ...c.customRoles.snap!, extra: { skills: ["snap", "helper-skill"] } } } }));
    const out = await exportAgentFile(await loadConfig(), "snap", deps());
    expect(out.note).toBe("Not included: helper-skill. The receiver needs these skills installed.");
    expect(parseAgentFile(out.text).files.length).toBe(2);
  });

  test("a secret in a script refuses the export with file:line", async () => {
    await ownAgent(`const a = 1;\nconst token = "ghp_${"a1".repeat(18)}";\n`);
    await expect(exportAgentFile(await loadConfig(), "snap", deps())).rejects.toThrow("scripts/snap.mjs:2 secret");
  });

  test("an edited market agent exports the pristine signed version and says the edits are left out", async () => {
    await addMarketEntry(fake.entry());
    await applyConfig(marketHireBuild(await planHire(fake.entry(), BUNDLE_ID, {}, deps()), undefined, undefined, true).build);
    await applyConfig((c) => ({ ...c, customRoles: { ...c.customRoles, shot: { ...c.customRoles.shot!, prompt: "Edited here." } } }));
    const out = await exportAgentFile(await loadConfig(), "shot", deps());
    expect(out.note).toBe("Your edits to shot are left out: the file carries the market's signed version 1.0.0.");
    const file = parseAgentFile(out.text);
    expect(file.agent.content).toBe(AGENT());
    expect(file.market).toEqual({ url: "https://bundle.example.com", manifest: fake.versions.get("1.0.0")!.manifest });
    expect(file.files.map((f) => f.content)).toEqual([V1_FILES["SKILL.md"], V1_FILES["scripts/shot.mjs"]]);
    expect((await planAgentFile(out.text, { deps: deps() })).kind).toBe("same");
  });

  test("an unknown agent is refused", async () => {
    await expect(exportAgentFile(await loadConfig(), "nobody", deps())).rejects.toThrow(/not found/);
  });
});
