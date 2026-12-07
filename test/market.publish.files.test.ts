import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { publishVerbs } from "../src/commands/market.publish.command.ts";
import { makePublishedReads } from "../src/server/market.published.api.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { saveMarketToken } from "../src/market/market.credentials.ts";
import { collectSkillFiles, modeOf } from "../src/market/market.publish.files.ts";
import { previewAgentPublish, publishAgent } from "../src/market/market.publish.ts";
import { scrubCode, type MachineNames } from "../src/market/market.publish.scrub.ts";
import { fakeMarket, MARKET_URL, pinned } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const WHO: MachineNames = { username: "dewi", hostname: "dewi-mbp", home: "/Users/dewi" }; // test-only
const skill = (...p: string[]) => join(claudeDir(), "skills", "shot", ...p);
const put = (rel: string, text: string, mode = 0o644) => {
  const f = skill(...rel.split("/"));
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, text);
  chmodSync(f, mode);
};

beforeEach(async () => {
  put("SKILL.md", "---\nname: shot\ndescription: Take screenshots\n---\nRun scripts/shot.mjs\n");
  put("scripts/shot.mjs", "#!/usr/bin/env node\nconsole.log(1)\n", 0o755); // the #! line is what marks it executable on Windows
  put("references/limits.md", "limits\n");
  const c = await loadConfig();
  await saveConfig({ ...c, customRoles: { shot: { tier: "work", description: "Takes screenshots. Use when a page needs one.", tools: ["Read", "Bash"], prompt: "Shoot.", extra: { skills: ["shot"] } } } });
});

describe("modeOf", () => {
  const plain = new TextEncoder().encode("console.log(1)\n");
  const shebang = new TextEncoder().encode("#!/bin/sh\n");
  test("POSIX reads the executable bits and ignores the content", () => {
    expect(modeOf(0o755, plain, "linux")).toBe("0755");
    expect(modeOf(0o744, plain, "darwin")).toBe("0755");
    expect(modeOf(0o644, shebang, "linux")).toBe("0644");
  });
  test("Windows has no bits (stat says 0666): only a #! first line makes a script executable", () => {
    expect(modeOf(0o666, plain, "win32")).toBe("0644");
    expect(modeOf(0o666, shebang, "win32")).toBe("0755");
    expect(modeOf(0o666, new Uint8Array(), "win32")).toBe("0644");
  });
});

describe("collectSkillFiles", () => {
  test("sorted by path, executable bit gives 0755, SKILL.md name follows the slug", () => {
    const files = collectSkillFiles("shot", "page-shot");
    expect(files.map((f) => [f.path, f.mode])).toEqual([["SKILL.md", "0644"], ["references/limits.md", "0644"], ["scripts/shot.mjs", "0755"]]);
    expect(files.find((f) => f.path === "SKILL.md")!.content).toContain("name: page-shot\n");
    expect(collectSkillFiles("shot", "shot").find((f) => f.path === "SKILL.md")!.content).toContain("name: shot\n");
  });

  test("a symlink is refused", () => {
    symlinkSync(skill("SKILL.md"), skill("references", "link.md"));
    expect(() => collectSkillFiles("shot", "shot")).toThrow("symlink");
  });

  test("a path outside the contract is refused", () => {
    put("notes.txt", "top-level file");
    expect(() => collectSkillFiles("shot", "shot")).toThrow(/top level/);
  });

  test("a NUL byte is refused", () => {
    put("assets/a.txt", "a\0b");
    expect(() => collectSkillFiles("shot", "shot")).toThrow(/NUL/);
  });

  test("more than 32 files are refused", () => {
    for (let i = 0; i < 33; i++) put(`assets/f${i}.txt`, "x");
    expect(() => collectSkillFiles("shot", "shot")).toThrow(/more than 32/);
  });
});

describe("scrubCode", () => {
  test("a 64-hex sha and a `password:` identifier pass", () => {
    const code = `const SHA = "${"ab12".repeat(16)}";\nconst schema = { password: string };\npassword: "x"\n`;
    expect(scrubCode(code, "scripts/a.mjs", WHO)).toEqual([]);
  });

  test("a token, a PEM block, a home path and an email are refused with file:line", () => {
    const code = ["ok", `const t = "ghp_${"a1B2".repeat(6)}";`, "-----BEGIN PRIVATE KEY-----", "const p = '/Users/someone/x';", "// ana@example.com"].join("\n");
    const hits = scrubCode(code, "scripts/a.mjs", WHO).map((f) => `${f.where}:${f.line} ${f.rule}`);
    expect(hits).toEqual(["scripts/a.mjs:2 secret", "scripts/a.mjs:3 secret", "scripts/a.mjs:4 home-path", "scripts/a.mjs:5 email"]);
  });
});

describe("publishing an agent with its skill", () => {
  const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-06T10:00:00Z") });
  let fake = fakeMarket();
  beforeEach(() => {
    fake = fakeMarket();
    authorMarket(fake);
    saveMarketToken(MARKET_URL, TOKEN, HANDLE);
  });

  test("the dry run lists the files and previewSha changes when one changes", async () => {
    const a = await previewAgentPublish(pinned(), "shot", {}, deps());
    expect(a.files.map((f) => f.path)).toEqual(["SKILL.md", "references/limits.md", "scripts/shot.mjs"]);
    expect(a.agentMd).toContain("skills:\n  - shot");
    put("scripts/shot.mjs", "console.log(2)\n", 0o755);
    expect((await previewAgentPublish(pinned(), "shot", {}, deps())).previewSha).not.toBe(a.previewSha);
  });

  test("the upload and the lint carry the files; a secret in a script refuses the publish", async () => {
    const p = await previewAgentPublish(pinned(), "shot", {}, deps());
    await publishAgent(pinned(), "shot", { previewSha: p.previewSha }, deps());
    const sent = fake.calls.filter((c) => c.key.includes("/versions") || c.key.includes("/publish/lint")).map((c) => JSON.parse(c.body!));
    expect(sent.length).toBe(3); // lint of the dry run, lint of the publish, the version
    for (const b of sent) expect(b.files.map((f: { mode: string }) => f.mode)).toEqual(["0644", "0644", "0755"]);
    expect(sent[2].files[0]).toEqual({ path: "SKILL.md", content: expect.any(String), mode: "0644" });
    put("scripts/shot.mjs", `const k = "ghp_${"a1B2".repeat(6)}";\n`, 0o755);
    const bad = await previewAgentPublish(pinned(), "shot", {}, deps());
    expect(bad.ok).toBe(false);
    expect(bad.scrub[0]).toMatchObject({ where: "skill/scripts/shot.mjs", line: 1, rule: "secret" });
  });

  test("the CLI dry run lists every file with size, mode and sha", async () => {
    await addMarketEntry(pinned());
    const lines: string[] = [];
    await publishVerbs({ market: deps(), ask: null }).publish(["shot"], { "dry-run": true }, (l) => lines.push(l));
    const text = lines.join("\n");
    expect(text).toContain("skill files (3):");
    expect(text).toMatch(/scripts\/shot\.mjs {2}35 bytes {2}0755 {2}sha256 [0-9a-f]{64}/);
  });

  test("the badge says published until a script of the skill changes, then changed", async () => {
    await addMarketEntry(pinned());
    const p = await previewAgentPublish(pinned(), "shot", {}, deps());
    await publishAgent(pinned(), "shot", { previewSha: p.previewSha }, deps());
    const badge = async () => (await makePublishedReads(deps()).read(new URL("http://x/api/market/published"))).items[0]!.state;
    expect(await badge()).toBe("published");
    put("scripts/shot.mjs", "console.log(2)\n", 0o755);
    expect(await badge()).toBe("changed");
  });
});
