import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { marketRefreshTick } from "../src/host/market.refresh.tick.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { fetchVerifiedVersion } from "../src/market/market.client.ts";
import { readBlob } from "../src/market/market.cache.ts";
import { marketFireBuild } from "../src/market/market.fire.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { isEdited } from "../src/market/market.installed.ts";
import { marketUpdateBuild, planUpdate } from "../src/market/market.update.ts";
import { AGENT, BUNDLE_ID, SCRIPT, SKILL_MD, bundleMarket } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const skillDir = (name = "shot") => join(ctx.claude, "skills", name);
const agentFile = (name = "shot") => join(ctx.claude, "agents", `${name}.md`);
const V1 = { "SKILL.md": SKILL_MD(), "scripts/shot.mjs": SCRIPT(1) };
let fake = bundleMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-07T10:00:00Z") });

async function hire(o: { as?: string; version?: string; acceptCode?: boolean } = {}) {
  const plan = await planHire(fake.entry(), BUNDLE_ID, o, deps());
  const { build, done } = marketHireBuild(plan, o.as, undefined, o.acceptCode ?? true);
  await applyConfig(build);
  return done.name;
}
async function update(o: { action?: "keep" | "take"; code?: boolean } = {}) {
  const plan = await planUpdate("shot", undefined, deps());
  const { build, done } = marketUpdateBuild(plan, o.action, true, o.code ?? false);
  await applyConfig(build);
  return { plan, done };
}

beforeEach(async () => {
  fake = bundleMarket();
  await fake.publish("1.0.0", V1);
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
  await addMarketEntry(fake.entry());
});

describe("verify", () => {
  test("a wrong file sha or size is refused before anything is cached", async () => {
    fake.serve("1.0.0", "scripts/shot.mjs", SCRIPT(2)); // same size, other bytes
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.0.0", deps())).rejects.toThrow(/sha256/);
    fake.serve("1.0.0", "scripts/shot.mjs", `${SCRIPT(1)}// more`);
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.0.0", deps())).rejects.toThrow(/size/);
    expect(await readBlob(sha256Hex(new TextEncoder().encode(SKILL_MD())))).toBeUndefined();
    expect(await readBlob(sha256Hex(new TextEncoder().encode(AGENT())))).toBeUndefined();
  });

  test("SKILL.md must carry the agent's name, and the agent must list the skill", async () => {
    await fake.publish("1.1.0", { ...V1, "SKILL.md": SKILL_MD("x\n", "other") });
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.1.0", deps())).rejects.toThrow(/named "other"/);
    await fake.publish("1.2.0", V1, AGENT().replace("skills: shot\n", ""));
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.2.0", deps())).rejects.toThrow(/skills/);
  });

  test("a bundle without SKILL.md or with an unsafe path is refused", async () => {
    await fake.publish("1.1.0", { "scripts/shot.mjs": SCRIPT() });
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.1.0", deps())).rejects.toThrow(/SKILL\.md/);
    await fake.publish("1.2.0", { ...V1, "scripts/../x.mjs": "x" });
    await expect(fetchVerifiedVersion(fake.entry(), BUNDLE_ID, "1.2.0", deps())).rejects.toThrow();
  });
});

describe("hire", () => {
  test("code needs consent: refused without acceptCode, installed with it; the preview lists the files", async () => {
    const plan = await planHire(fake.entry(), BUNDLE_ID, {}, deps());
    expect(plan.preview.code).toEqual({ files: [{ path: "SKILL.md", size: SKILL_MD().length, mode: "0644" }, { path: "scripts/shot.mjs", size: SCRIPT(1).length, mode: "0755" }], totalBytes: SKILL_MD().length + SCRIPT(1).length });
    await expect(hire({ acceptCode: false })).rejects.toThrow(/--accept-code/);
    expect(existsSync(skillDir())).toBe(false);
    expect(existsSync(agentFile())).toBe(false);
    await hire();
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    expect(readFileSync(agentFile(), "utf8")).toContain("skills:\n  - shot");
    expect((await loadConfig()).customRoles.shot!.origin!.files!.map((f) => f.path)).toEqual(["SKILL.md", "scripts/shot.mjs"]);
  });

  test("offline: a second hire comes from the cached manifest and blobs", async () => {
    await planHire(fake.entry(), BUNDLE_ID, {}, deps());
    const down = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
    const plan = await planHire(fake.entry(), BUNDLE_ID, { version: "1.0.0" }, { fetchFn: down });
    expect(plan.verified.files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/shot.mjs"]);
    expect(plan.verified.stale).toBe(true);
  });

  test("--as renames the agent, the skill folder, its name and the agent's skills entry together", async () => {
    expect(await hire({ as: "shooter" })).toBe("shooter");
    expect(readFileSync(join(skillDir("shooter"), "SKILL.md"), "utf8")).toContain("name: shooter");
    expect(readFileSync(agentFile("shooter"), "utf8")).toContain("skills:\n  - shooter");
    expect(existsSync(skillDir("shot"))).toBe(false);
    expect(await isEdited(await loadConfig(), "shooter")).toBe(false);
  });

  test("an agent without files hires as before, needs no consent and has no code preview", async () => {
    await fake.publish("2.0.0", {}, AGENT().replace("skills: shot\n", ""));
    const plan = await planHire(fake.entry(), BUNDLE_ID, { version: "2.0.0" }, deps());
    expect(plan.preview.code).toBeUndefined();
    await applyConfig(marketHireBuild(plan, undefined).build);
    expect((await loadConfig()).customRoles.shot!.origin!.files).toBeUndefined();
    expect(existsSync(skillDir())).toBe(false);
  });
});

describe("update", () => {
  test("changed code needs consent; md-only changes do not", async () => {
    await hire();
    await fake.publish("1.1.0", { ...V1, "scripts/shot.mjs": SCRIPT(2) });
    const plan = await planUpdate("shot", undefined, deps());
    expect(plan.preview).toMatchObject({ codeConsent: true, codeChanged: { added: [], removed: [], changed: ["scripts/shot.mjs"] } });
    await expect(applyConfig(marketUpdateBuild(plan, undefined, false, false).build)).rejects.toThrow(/--accept-code/);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(1));
    await applyConfig(marketUpdateBuild(plan, undefined, false, true).build);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(2));

    await fake.publish("1.2.0", { "SKILL.md": SKILL_MD("# Run, reworded\n"), "scripts/shot.mjs": SCRIPT(2) });
    const { plan: md } = await update();
    expect(md.preview).toMatchObject({ codeConsent: false, codeChanged: { changed: ["SKILL.md"] } });
    expect(readFileSync(join(skillDir(), "SKILL.md"), "utf8")).toContain("reworded");
  });

  test("an edited skill folder needs keep or take; take backs it up, keep leaves it", async () => {
    await hire();
    writeFileSync(join(skillDir(), "scripts", "shot.mjs"), "// mine\n");
    await fake.publish("1.1.0", { ...V1, "scripts/shot.mjs": SCRIPT(2) });
    const plan = await planUpdate("shot", undefined, deps());
    expect(plan.preview).toMatchObject({ edited: true, bundleEdited: true });
    await expect(applyConfig(marketUpdateBuild(plan, undefined, false, true).build)).rejects.toThrow(/keep/);

    await applyConfig(marketUpdateBuild(plan, "keep", false, false).build);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe("// mine\n");

    await fake.publish("1.2.0", { ...V1, "scripts/shot.mjs": SCRIPT(3) });
    const { done } = await update({ action: "take", code: true });
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT(3));
    const [saved] = readdirSync(join(ctx.app, "backups", "skills"));
    expect(saved).toMatch(/^shot-/);
    expect(readFileSync(join(ctx.app, "backups", "skills", saved!, "scripts", "shot.mjs"), "utf8")).toBe("// mine\n");
    expect(done.bundleBackup).toContain(saved!);
    expect(await isEdited(await loadConfig(), "shot")).toBe(false);
  });
});

describe("fire and revoke", () => {
  test("fire removes a pristine skill folder; an edited one needs --force and is backed up", async () => {
    await hire();
    await applyConfig(marketFireBuild("shot", false).build);
    expect(existsSync(skillDir())).toBe(false);
    await hire();
    mkdirSync(join(skillDir(), "references"), { recursive: true });
    writeFileSync(join(skillDir(), "references", "notes.md"), "mine\n");
    expect(await isEdited(await loadConfig(), "shot")).toBe(true);
    await expect(applyConfig(marketFireBuild("shot", false).build)).rejects.toThrow(/--force/);
    await applyConfig(marketFireBuild("shot", true).build);
    expect(existsSync(skillDir())).toBe(false);
    const [saved] = readdirSync(join(ctx.app, "backups", "skills"));
    expect(readFileSync(join(ctx.app, "backups", "skills", saved!, "references", "notes.md"), "utf8")).toBe("mine\n");
  });

  test("a revoked agent is disabled and its pristine skill folder goes with it", async () => {
    await hire();
    expect(existsSync(skillDir())).toBe(true);
    fake.revoked.push({ id: BUNDLE_ID, version: "1.0.0", reason: "bad", at: "2026-12-07T00:00:00Z" });
    await marketRefreshTick({ log: () => {}, market: deps() });
    expect((await loadConfig()).disabledRoles).toContain("shot");
    expect(existsSync(skillDir())).toBe(false);
  });
});
