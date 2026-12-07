import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { frontmatterMap } from "../src/agents/agent.frontmatter.ts";
import { run } from "../src/cli.ts";
import { applyConfig, configEtag } from "../src/config/config.apply.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { readText } from "../src/install/install.target.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { fetchVerifiedVersion } from "../src/market/market.client.ts";
import { readBlob } from "../src/market/market.cache.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { mapMarketAgent } from "../src/market/market.installed.ts";
import { hireMembers } from "../src/market/market.pack.ts";
import { collectSkillFiles } from "../src/market/market.publish.files.ts";
import { marketUpdateBuild, planUpdate } from "../src/market/market.update.ts";
import { hire as apiHire } from "../src/server/market.write.api.ts";
import { changesProtection } from "../src/policy/policy.three.ts";
import { AGENT, BUNDLE_ID, SCRIPT, SKILL_MD, bundleMarket } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });
const skillDir = () => join(ctx.claude, "skills", "shot");
const V1 = { "SKILL.md": SKILL_MD(), "scripts/shot.mjs": SCRIPT(1) };
const AGENT_CALLER: Caller = { agent: true, id: "s1", by: "manager:s1" };
let fake = bundleMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-07T10:00:00Z") });
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const [log, err] = [console.log, process.stderr.write];
  console.log = () => {};
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try { return await fn(); } finally { console.log = log; process.stderr.write = err; }
};
async function cli(argv: string[], env: Record<string, string> = {}): Promise<{ code: number; err?: string }> {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await quiet(async () => ({ code: await run(argv) }));
  } catch (err) {
    return { code: 1, err: (err as Error).message };
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}
const etag = async () => configEtag(await readText(configPath()));
async function hireOwn() {
  const plan = await planHire(fake.entry(), BUNDLE_ID, {}, deps());
  await applyConfig(marketHireBuild(plan, undefined, undefined, true).build);
}

beforeEach(async () => {
  delete process.env.CLAUDECODE;
  delete process.env.CLAUDE_CODE_SESSION_ID;
  delete process.env.CLAUDE_MANAGER_HOST_SESSION;
  fake = bundleMarket();
  globalThis.fetch = fake.fetchFn; // test-only: no network
  await fake.publish("1.0.0", V1);
  await quiet(() => run(["install"]));
  await addMarketEntry(fake.entry());
});

describe("code consent is the owner's alone", () => {
  test("API: no acceptCode is refused, an agent with acceptCode is refused, the owner's is accepted", async () => {
    const real = async (body: Record<string, unknown>, caller?: Caller) => apiHire({ body: { id: BUNDLE_ID, ...body }, ifMatch: await etag(), caller, deps: deps(), param: undefined });
    await expect(real({})).rejects.toThrow(/--accept-code/);
    await expect(real({ acceptCode: true }, AGENT_CALLER)).rejects.toThrow(/Only the owner/);
    expect(existsSync(skillDir())).toBe(false);
    expect((await real({ acceptCode: true })).status).toBe(201);
    expect(existsSync(join(skillDir(), "scripts", "shot.mjs"))).toBe(true);
  });

  test("CLI: --accept-code absent is refused, an agent session with it is refused, the owner's terminal with it works", async () => {
    expect((await cli(["market", "hire", BUNDLE_ID, "--yes"])).err).toMatch(/--accept-code/);
    const agent = await cli(["market", "hire", BUNDLE_ID, "--yes", "--accept-code"], { CLAUDECODE: "1" });
    expect(agent.err).toMatch(/Only the owner/);
    expect(existsSync(skillDir())).toBe(false);
    expect((await cli(["market", "hire", BUNDLE_ID, "--yes", "--accept-code"])).code).toBe(0);
    expect(existsSync(join(skillDir(), "SKILL.md"))).toBe(true);
  });

  test("an agent updating code is refused; the terminal asks for the owner's yes (market hire/update --accept-code)", async () => {
    await hireOwn();
    await fake.publish("1.1.0", { ...V1, "scripts/shot.mjs": SCRIPT(2) });
    const plan = await planUpdate("shot", undefined, deps());
    await expect(applyConfig(marketUpdateBuild(plan, undefined, false, true, AGENT_CALLER).build)).rejects.toThrow(/Only the owner/);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    await applyConfig(marketUpdateBuild(plan, undefined, false, true, { agent: false, id: null, by: "cli" }).build);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(2));
    for (const verb of ["hire", "update"]) {
      expect(changesProtection({ argv: ["claude-manager", "market", verb, "x", "--accept-code"], outs: [] } as never, false, undefined)).toBe(true);
      expect(changesProtection({ argv: ["claude-manager", "market", verb, "x"], outs: [] } as never, false, undefined)).toBe(false);
    }
  });

  test("an agent can still hire an agent without code", async () => {
    await fake.publish("2.0.0", {}, AGENT().replace("skills: shot\n", ""));
    const plan = await planHire(fake.entry(), BUNDLE_ID, { version: "2.0.0" }, deps());
    await applyConfig(marketHireBuild(plan, undefined, undefined, false, AGENT_CALLER).build);
    expect((await loadConfig()).customRoles.shot).toBeDefined();
  });
});

describe("division packs", () => {
  test("a member with code is refused unless it is already hired at the pinned version", async () => {
    const plan = await planHire(fake.entry(), BUNDLE_ID, {}, deps());
    const member = { id: BUNDLE_ID, pinned: "1.0.0", version: "1.0.0", action: "hire" as const, name: "", note: null, verified: plan.verified, mapped: mapMarketAgent(plan.verified.text, BUNDLE_ID, "shot", true) };
    const pack = { market: fake.entry(), members: [member], now: new Date() };
    const config = await loadConfig();
    expect(() => hireMembers(config, pack)).toThrow(`${BUNDLE_ID} includes code; hire it on its own with --accept-code first.`);
    expect(existsSync(skillDir())).toBe(false);
  });

  test("a pack reuses a bundled member hired on its own at the same version", async () => {
    const plan = await planHire(fake.entry(), BUNDLE_ID, {}, deps());
    await hireOwn();
    const member = { id: BUNDLE_ID, pinned: "1.0.0", version: "1.0.0", action: "hire" as const, name: "", note: null, verified: plan.verified, mapped: mapMarketAgent(plan.verified.text, BUNDLE_ID, "shot", true) };
    const { members } = hireMembers(await loadConfig(), { market: fake.entry(), members: [member], now: new Date() });
    expect(members[0]).toMatchObject({ action: "reuse", name: "shot" });
  });
});

describe("missing blobs", () => {
  test("an unrelated apply still succeeds; update of the same version restores the blob", async () => {
    await hireOwn();
    const sha = sha256Hex(new TextEncoder().encode(SCRIPT(1)));
    rmSync(join(ctx.app, "market", "blobs", sha));
    expect(await readBlob(sha)).toBeUndefined();
    await quiet(() => applyConfig((c) => ({ ...c, customRoles: { ...c.customRoles, helper: { tier: "work", description: "unrelated" } } })));
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    const plan = await planUpdate("shot", undefined, deps());
    expect(plan.preview).toMatchObject({ from: "1.0.0", to: "1.0.0", codeConsent: false });
    await applyConfig(marketUpdateBuild(plan, undefined, false, false).build);
    expect(await readBlob(sha)).toBeDefined();
    await expect(planUpdate("shot", undefined, deps())).rejects.toThrow(/already at/);
  });
});

describe("mode-only changes", () => {
  test("0644 -> 0755 needs consent and is applied", async () => {
    await hireOwn();
    await fake.publish("1.1.0", V1, AGENT(), { "SKILL.md": "0755" });
    const plan = await planUpdate("shot", undefined, deps());
    expect(plan.preview).toMatchObject({ codeConsent: true, codeChanged: { changed: ["SKILL.md"], mode: ["SKILL.md"] } });
    await expect(applyConfig(marketUpdateBuild(plan, undefined, false, false).build)).rejects.toThrow(/--accept-code/);
    await applyConfig(marketUpdateBuild(plan, undefined, false, true).build);
    if (process.platform !== "win32") expect(lstatSync(join(skillDir(), "SKILL.md")).mode & 0o777).toBe(0o755);
  });
});

describe("client-side SKILL.md rules", () => {
  const skill = (front: string, body = "x\n") => `---\nname: shot\ndescription: d\n${front}---\n${body}`;
  const refused = async (text: string, re: RegExp) => {
    await fake.publish("3.0.0", { "SKILL.md": text });
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "3.0.0", deps())).rejects.toThrow(re);
  };
  test("forbidden front-matter keys are refused, however they are spelled", async () => {
    await refused(skill("allowed-tools: Bash\n"), /not allowed/);
    await refused(skill("allowed_tools: Bash\n"), /not allowed/);
    await refused(skill("Hooks:\n  x: y\n"), /not allowed/);
    await refused(skill("context: fork\n"), /not allowed/);
    await refused(skill("agent: general\n"), /not allowed/);
    await refused(skill("disable_model_invocation: true\n"), /not allowed/);
    await fake.publish("3.1.0", { "SKILL.md": skill("disable-model-invocation: false\n") });
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "3.1.0", deps())).resolves.toBeDefined();
  });
  test("inline commands and ```! fences are refused anywhere; a duplicate name is refused", async () => {
    await refused(skill("", "run !" + "`ls`\n"), /inline shell/);
    await refused(skill("", "text\n\n````!\nls\n```\n"), /inline shell/);
    await refused(skill("name: other\n"), /twice/);
  });
});

describe("front-matter lists", () => {
  test("skills reads the same as a plain value, a flow list and a block list", () => {
    const form = (v: string) => frontmatterMap(`---\nname: x\n${v}\n---\n`).skills;
    expect(form("skills: screenshot")).toBe("screenshot");
    expect(form("skills: [screenshot]")).toBe("screenshot");
    expect(form("skills: [a, 'b']")).toBe("a, b");
    expect(form("skills:\n  - screenshot")).toBe("screenshot");
    expect(form("skills:\n  - a\n  - b")).toBe("a, b");
  });
});

describe("publish files", () => {
  test("OS litter is skipped and listed as ignored", () => {
    const root = join(ctx.claude, "skills", "mine");
    mkdirSync(join(root, "sub"), { recursive: true });
    writeFileSync(join(root, "SKILL.md"), SKILL_MD("x\n", "mine"));
    writeFileSync(join(root, ".DS_Store"), "junk");
    writeFileSync(join(root, "sub", "Thumbs.db"), "junk");
    const ignored: string[] = [];
    expect(collectSkillFiles("mine", "mine", ignored).map((f) => f.path)).toEqual(["SKILL.md"]);
    expect(ignored.sort()).toEqual([".DS_Store", "sub/Thumbs.db"]);
    expect(readdirSync(root).length).toBe(3);
  });
});
