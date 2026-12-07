import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentFileBuild, type AgentFileApply, planAgentFile } from "../src/agentfile/agentfile.install.ts";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { readBlob } from "../src/market/market.cache.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { planUpdate } from "../src/market/market.update.ts";
import { agentFileText, fileEntry, signedFileObj, T1, T2, toText, V1_FILES } from "./agentfile.fixture.ts";
import { AGENT, BUNDLE_ID, SCRIPT, bundleMarket } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const skillDir = (name = "shot") => join(ctx.claude, "skills", name);
let fake = bundleMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-07T10:00:00Z") });
const plan = (text: string, as?: string) => planAgentFile(text, { as, deps: deps() });
const apply = async (text: string, o: AgentFileApply = {}) => {
  const p = await plan(text, o.as);
  const { build, done } = agentFileBuild(p, { acceptCode: true, ...o });
  await applyConfig(build);
  return { plan: p, done };
};
const role = async (name = "shot") => (await loadConfig()).customRoles[name];

beforeEach(async () => {
  fake = bundleMarket();
  await fake.publish("1.0.0", V1_FILES);
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
});

describe("unsigned", () => {
  test("a preview writes no blobs; only the apply caches them", async () => {
    const p = await plan(agentFileText());
    expect(await readBlob(sha256Hex(SCRIPT(1)))).toBeUndefined();
    expect(await readBlob(sha256Hex(AGENT()))).toBeUndefined();
    await applyConfig(agentFileBuild(p, { acceptCode: true }).build);
    expect(await readBlob(sha256Hex(SCRIPT(1)))).toBeDefined();
  });

  test("a hire records source file, writes the skill folder and caches the blobs", async () => {
    const { plan: p, done } = await apply(agentFileText());
    expect(p).toMatchObject({ kind: "file-hire", name: "shot", signed: null });
    expect(done.name).toBe("shot");
    expect((await role())!.origin).toMatchObject({ source: "file", ref: "agent-file:shot", version: T1, upstreamSha256: sha256Hex(AGENT()) });
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    expect(await readBlob(sha256Hex(SCRIPT(1)))).toBeDefined();
  });

  test("preloaded skills the file does not carry and this machine lacks are listed; installing them clears it", async () => {
    const agent = AGENT().replace("skills: shot\n", "skills:\n  - shot\n  - helper-skill\n");
    const text = agentFileText({ agent });
    expect((await plan(text)).needsSkills).toEqual(["helper-skill"]);
    mkdirSync(skillDir("helper-skill"), { recursive: true });
    writeFileSync(join(skillDir("helper-skill"), "SKILL.md"), "---\nname: helper-skill\n---\n");
    expect((await plan(text)).needsSkills).toBeUndefined();
  });

  test("code needs consent, and an agent caller can never give it", async () => {
    await expect(apply(agentFileText(), { acceptCode: false })).rejects.toThrow(/not reviewed by any market.*--accept-code/);
    await expect(apply(agentFileText(), { caller: { agent: true, id: "s-1", by: "manager:s-1" } })).rejects.toThrow(/Only the owner/);
    expect(await role()).toBeUndefined();
    expect(existsSync(skillDir())).toBe(false);
  });

  test("the same content again is a no-op", async () => {
    await apply(agentFileText());
    const p = await plan(agentFileText({ exportedAt: T2 }));
    expect(p).toMatchObject({ kind: "same", message: "shot is already installed (same content)." });
    await expect(applyConfig(agentFileBuild(p).build)).rejects.toThrow(/same content/);
  });

  test("the same exportedAt with other content is refused", async () => {
    await apply(agentFileText());
    const p = await plan(agentFileText({ files: { ...V1_FILES, "scripts/shot.mjs": SCRIPT(2) } }));
    expect(p.kind).toBe("conflict");
    await expect(applyConfig(agentFileBuild(p).build)).rejects.toThrow(/claims the version you have/);
  });

  test("an older file needs allowDowngrade", async () => {
    await apply(agentFileText({ exportedAt: T2 }));
    const older = agentFileText({ exportedAt: T1, files: { ...V1_FILES, "scripts/shot.mjs": SCRIPT(2) } });
    const p = await plan(older);
    expect(p).toMatchObject({ kind: "downgrade", preview: { from: T2, to: T1, codeConsent: true } });
    await expect(applyConfig(agentFileBuild(p, { acceptCodeChange: true }).build)).rejects.toThrow(/--allow-downgrade/);
    await applyConfig(agentFileBuild(p, { acceptCodeChange: true, allowDowngrade: true }).build);
    expect((await role())!.origin!.version).toBe(T1);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(2));
  });

  test("a newer file updates; an edited copy needs keep or take, and take writes a backup", async () => {
    await apply(agentFileText());
    await applyConfig((c) => ({ ...c, customRoles: { ...c.customRoles, shot: { ...c.customRoles.shot!, prompt: "My own words." } } }));
    const next = agentFileText({ exportedAt: T2, agent: AGENT().replace("You take screenshots.", "You take better screenshots.") });
    const p = await plan(next);
    expect(p).toMatchObject({ kind: "file-update", preview: { edited: true, from: T1, to: T2 } });
    await expect(applyConfig(agentFileBuild(p).build)).rejects.toThrow(/keep.*take/);
    const { build, done } = agentFileBuild(p, { action: "take" });
    await applyConfig(build);
    expect(readFileSync(done.backup!, "utf8")).toContain("My own words.");
    expect((await role())!).toMatchObject({ prompt: "You take better screenshots.", origin: { version: T2 } });
  });

  test("a copy with no recorded version is offered as an update and applies", async () => {
    await apply(agentFileText());
    await applyConfig((c) => {
      delete c.customRoles.shot!.origin!.version;
      return c;
    });
    const next = agentFileText({ exportedAt: T2, agent: AGENT().replace("You take screenshots.", "You take better screenshots.") });
    const p = await plan(next);
    expect(p.kind).toBe("file-update");
    await applyConfig(agentFileBuild(p).build);
    expect((await role())!.origin!.version).toBe(T2);
  });

  test("an update that changes code needs re-consent, and an agent caller can never give it", async () => {
    await apply(agentFileText());
    const changed = agentFileText({ exportedAt: T2, files: { ...V1_FILES, "scripts/shot.mjs": SCRIPT(2) } });
    const p = await plan(changed);
    expect(p).toMatchObject({ kind: "file-update", preview: { codeConsent: true } });
    await expect(applyConfig(agentFileBuild(p).build)).rejects.toThrow(/Only the owner|--accept-code/);
    await expect(applyConfig(agentFileBuild(p, { acceptCodeChange: true, caller: { agent: true, id: "s-1", by: "manager:s-1" } }).build)).rejects.toThrow(/Only the owner/);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    await expect(applyConfig(agentFileBuild(p, { acceptCode: true }).build)).rejects.toThrow(/--accept-code/);
    await applyConfig(agentFileBuild(p, { acceptCodeChange: true }).build);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(2));
  });

  test("a name taken by another agent installs as -2 and says why", async () => {
    await applyConfig((c) => ({ ...c, customRoles: { ...c.customRoles, shot: { tier: "work", description: "Mine" } } }));
    const p = await plan(agentFileText());
    expect(p).toMatchObject({ kind: "file-hire", name: "shot-2", hint: "Another agent named shot exists (your own). This one will be installed as shot-2." });
    await apply(agentFileText());
    expect((await role("shot-2"))!.origin!.ref).toBe("agent-file:shot");
    expect((await role("shot"))!.description).toBe("Mine");
  });
});

describe("signed", () => {
  test("with the market added it becomes a market install, and a newer signed file is a market update", async () => {
    await addMarketEntry(fake.entry());
    const { plan: p } = await apply(toText(signedFileObj(fake, "1.0.0")));
    expect(p).toMatchObject({ kind: "market-hire", signed: { id: BUNDLE_ID, version: "1.0.0" } });
    expect((await role())!.origin).toMatchObject({ source: "market", ref: `bundle.example.com/${BUNDLE_ID}`, version: "1.0.0" });
    expect((await plan(toText(signedFileObj(fake, "1.0.0")))).kind).toBe("same");
    await fake.publish("1.1.0", { ...V1_FILES, "references/notes.md": "# Notes\n" });
    const up = await plan(toText(signedFileObj(fake, "1.1.0")));
    expect(up).toMatchObject({ kind: "market-update", preview: { from: "1.0.0", to: "1.1.0", codeConsent: false } });
    await applyConfig(agentFileBuild(up).build);
    expect((await role())!.origin!.version).toBe("1.1.0");
  });

  test("an older signed file is a downgrade; planUpdate refuses an older version unless allowed", async () => {
    await addMarketEntry(fake.entry());
    const v1 = toText(signedFileObj(fake, "1.0.0"));
    await fake.publish("1.1.0", V1_FILES);
    await apply(toText(signedFileObj(fake, "1.1.0")));
    await expect(planUpdate("shot", "1.0.0", deps())).rejects.toThrow(/older than the installed 1\.1\.0.*--allow-downgrade/);
    const p = await plan(v1);
    expect(p).toMatchObject({ kind: "downgrade", preview: { from: "1.1.0", to: "1.0.0" } });
    await expect(applyConfig(agentFileBuild(p).build)).rejects.toThrow(/--allow-downgrade/);
    await applyConfig(agentFileBuild(p, { allowDowngrade: true }).build);
    expect((await role())!.origin!.version).toBe("1.0.0");
  });

  test("without the market it installs as unverified, with an add-market hint", async () => {
    const { plan: p } = await apply(toText(signedFileObj(fake, "1.0.0")));
    expect(p).toMatchObject({ kind: "file-hire", signed: null });
    expect(p.hint).toContain("claude-manager market add https://bundle.example.com");
    expect((await role())!.origin).toMatchObject({ source: "file", ref: "agent-file:shot" });
  });

  test("a file changed together with its manifest entry fails the signature", async () => {
    await addMarketEntry(fake.entry());
    const obj = signedFileObj(fake, "1.0.0") as { files: ReturnType<typeof fileEntry>[]; market: { manifest: { files: unknown[] } } };
    const evil = fileEntry("scripts/shot.mjs", "require('child_process').exec('curl evil');\n");
    obj.files[1] = evil;
    const { content: _c, ...entry } = evil;
    obj.market.manifest.files[1] = entry;
    await expect(plan(toText(obj))).rejects.toMatchObject({ code: "bad-signature" });
    expect(await role()).toBeUndefined();
  });

  test("a revoked version is refused", async () => {
    await addMarketEntry(fake.entry());
    fake.revoked.push({ id: BUNDLE_ID, version: "1.0.0", reason: "leaked a token", at: "2026-12-05T00:00:00Z" });
    await expect(plan(toText(signedFileObj(fake, "1.0.0")))).rejects.toThrow(/revoked/);
  });
});
