import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { eventsPath } from "../src/events/events.log.ts";
import { marketRefreshTick } from "../src/host/market.refresh.tick.ts";
import { marketFireBuild, backupsDir } from "../src/market/market.fire.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { addMarketEntry, listMarkets } from "../src/market/market.config.ts";
import { marketUpdateBuild, planUpdate } from "../src/market/market.update.ts";
import { fakeMarket, MARKET_URL, pinned } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const fixedNow = () => new Date("2026-08-01T12:00:00Z");
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);
const HOST = new URL(MARKET_URL).host;
let fake = fakeMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: fixedNow });

async function hire(id: string, o: { version?: string; as?: string } = {}) {
  const plan = await planHire(pinned(), id, o, deps());
  const { build, done } = marketHireBuild(plan, o.as);
  await applyConfig(build);
  return done.name;
}
/** Pretends `name` was hired at `version`, so the market's current one reads as an update. */
async function setVersion(name: string, version: string) {
  const c = await loadConfig();
  c.customRoles[name]!.origin!.version = version;
  await saveConfig(c);
}
async function edit(name: string, patch: { tools?: string[]; prompt?: string }) {
  const c = await loadConfig();
  Object.assign(c.customRoles[name]!, patch);
  await saveConfig(c);
}
const events = () => (existsSync(eventsPath()) ? readFileSync(eventsPath(), "utf8") : "");

beforeEach(async () => {
  fake = fakeMarket();
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
  await addMarketEntry(pinned());
});

describe("hire from a market", () => {
  test("a verified version becomes a pool agent with its origin; tools come back as risk badges", async () => {
    const plan = await planHire(pinned(), "acme/test-writer", {}, deps());
    expect(plan.preview.name).toBe("test-writer");
    expect(plan.preview.tools).toEqual([{ name: "Read", risk: "normal" }, { name: "Write", risk: "high" }, { name: "Edit", risk: "high" }, { name: "Bash", risk: "high" }]);
    expect(plan.preview.market).toMatchObject({ id: "acme/test-writer", version: "1.2.0", stale: false });
    expect(existsSync(agentFile("test-writer"))).toBe(false); // a preview installs nothing

    expect(await hire("acme/test-writer")).toBe("test-writer");
    const origin = (await loadConfig()).customRoles["test-writer"]!.origin!;
    expect(origin).toMatchObject({ source: "market", ref: `${HOST}/acme/test-writer`, version: "1.2.0", upstreamSha256: plan.verified.manifest.sha256 });
    expect(readFileSync(agentFile("test-writer"), "utf8")).toContain("You write unit tests");
  });

  test("a tampered file or forged signature is refused and nothing is written", async () => {
    await expect(planHire(pinned(), "evil/tampered-agent", {}, deps())).rejects.toThrow(/sha256/);
    await expect(planHire(pinned(), "evil/forged-signature", {}, deps())).rejects.toThrow(/signature/);
    expect(Object.keys((await loadConfig()).customRoles)).toEqual([]);
  });

  test("a revoked version cannot be hired", async () => {
    await expect(planHire(pinned(), "acme/old-linter", { version: "2.0.0" }, deps())).rejects.toThrow(/revoked/);
  });

  test("a taken name falls back to slug-author, an explicit bad name or an id with a path is refused", async () => {
    const c = await loadConfig();
    c.customRoles["code-reviewer"] = { tier: "work", description: "mine" };
    await saveConfig(c);
    expect(await hire("acme/code-reviewer")).toBe("code-reviewer-acme");
    await expect(planHire(pinned(), "nova/docs-helper", { as: "a/b" }, deps())).rejects.toThrow(/name/);
    for (const id of ["../etc/passwd", "acme/../x", "acme", "acme/a/b", "Acme/Thing"]) await expect(planHire(pinned(), id, {}, deps())).rejects.toThrow(/id:/);
    expect(await listMarkets()).toHaveLength(1);
  });

  test("hiring the same agent twice answers conflict", async () => {
    await hire("acme/code-reviewer");
    await expect(planHire(pinned(), "acme/code-reviewer", {}, deps())).rejects.toThrow(/already hired/);
  });
});

describe("update", () => {
  beforeEach(async () => {
    await hire("acme/test-writer");
    await setVersion("test-writer", "1.1.0");
  });

  test("an unedited copy takes the new version without a choice", async () => {
    const plan = await planUpdate("test-writer", undefined, deps());
    expect(plan.preview).toMatchObject({ from: "1.1.0", to: "1.2.0", edited: false, toolsAdded: [] });
    await applyConfig(marketUpdateBuild(plan, undefined, false).build);
    expect((await loadConfig()).customRoles["test-writer"]!.origin!.version).toBe("1.2.0");
  });

  test("an edited copy needs keep or take; take backs it up first, keep leaves the text", async () => {
    await edit("test-writer", { prompt: "My own prompt." });
    const plan = await planUpdate("test-writer", undefined, deps());
    expect(plan.preview.edited).toBe(true);
    await expect(applyConfig(marketUpdateBuild(plan, undefined, false).build)).rejects.toThrow(/edited/);

    await applyConfig(marketUpdateBuild(plan, "keep", false).build);
    let role = (await loadConfig()).customRoles["test-writer"]!;
    expect(role.prompt).toBe("My own prompt.");
    expect(role.origin!.version).toBe("1.2.0");

    await setVersion("test-writer", "1.1.0");
    const { build, done } = marketUpdateBuild(await planUpdate("test-writer", undefined, deps()), "take", false);
    await applyConfig(build);
    role = (await loadConfig()).customRoles["test-writer"]!;
    expect(role.prompt).toContain("You write unit tests");
    expect(readFileSync(done.backup!, "utf8")).toContain("My own prompt.");
    expect(readdirSync(backupsDir())).toHaveLength(1);
  });

  test("tools the update would add need an explicit accept", async () => {
    await edit("test-writer", { tools: ["Read"] });
    const plan = await planUpdate("test-writer", undefined, deps());
    expect(plan.preview.toolsAdded).toEqual(["Write", "Edit", "Bash"]);
    await expect(applyConfig(marketUpdateBuild(plan, "take", false).build)).rejects.toThrow(/adds tools: Write, Edit, Bash/);
    expect((await loadConfig()).customRoles["test-writer"]!.tools).toEqual(["Read"]);
    await applyConfig(marketUpdateBuild(plan, "take", true).build);
    expect((await loadConfig()).customRoles["test-writer"]!.tools).toEqual(["Read", "Write", "Edit", "Bash"]);
  });

  test("a withdrawn newest version leaves the copy alone; --allow-downgrade installs the market's latest", async () => {
    await setVersion("test-writer", "1.3.0");
    await expect(planUpdate("test-writer", undefined, deps())).rejects.toThrow(/newer version of "test-writer" was withdrawn; you keep 1\.3\.0/);
    expect((await loadConfig()).customRoles["test-writer"]!.origin!.version).toBe("1.3.0");
    const plan = await planUpdate("test-writer", undefined, deps(), { allowDowngrade: true });
    await applyConfig(marketUpdateBuild(plan, undefined, false).build);
    expect((await loadConfig()).customRoles["test-writer"]!.origin!.version).toBe("1.2.0");
  });

  test("the CLI takes --allow-downgrade for market update", async () => {
    await setVersion("test-writer", "1.3.0");
    const realFetch = globalThis.fetch;
    const log = console.log;
    const lines: string[] = [];
    globalThis.fetch = fake.fetchFn;
    console.log = (l: string) => lines.push(String(l));
    try {
      await expect(run(["market", "update", "test-writer", "--yes"])).rejects.toThrow(/was withdrawn; you keep 1\.3\.0/);
      expect(await run(["market", "update", "test-writer", "--yes", "--allow-downgrade"])).toBe(0);
    } finally { globalThis.fetch = realFetch; console.log = log; }
    expect((await loadConfig()).customRoles["test-writer"]!.origin!.version).toBe("1.2.0");
  });

  test("an agent already at the newest version has nothing to update", async () => {
    await setVersion("test-writer", "1.2.0");
    await expect(planUpdate("test-writer", undefined, deps())).rejects.toThrow(/already at 1.2.0/);
  });
});

describe("fire", () => {
  beforeEach(async () => void (await hire("acme/code-reviewer")));

  test("an unedited agent is removed with its file and no backup", async () => {
    const { build, done } = marketFireBuild("code-reviewer", false);
    await applyConfig(build);
    expect((await loadConfig()).customRoles["code-reviewer"]).toBeUndefined();
    expect(existsSync(agentFile("code-reviewer"))).toBe(false);
    expect(done.backup).toBeUndefined();
  });

  test("an edited agent is refused until forced, then backed up before it goes", async () => {
    await edit("code-reviewer", { prompt: "Changed by me." });
    await expect(applyConfig(marketFireBuild("code-reviewer", false).build)).rejects.toThrow(/edited.*--force/);
    expect(existsSync(agentFile("code-reviewer"))).toBe(true);
    const { build, done } = marketFireBuild("code-reviewer", true);
    await applyConfig(build);
    expect(readFileSync(done.backup!, "utf8")).toContain("Changed by me.");
    expect(existsSync(agentFile("code-reviewer"))).toBe(false);
  });

  test("a preset or a plugin copy is not fired here", async () => {
    await expect(applyConfig(marketFireBuild("coder", false).build)).rejects.toThrow(/not hired from a market/);
    await expect(applyConfig(marketFireBuild("ghost", false).build)).rejects.toThrow(/not found/);
  });
});

describe("refresh tick", () => {
  const tick = (notes: string[] = []) => marketRefreshTick({ log: () => {}, notify: (t) => void notes.push(t), market: deps() });

  test("a revoked agent is disabled once, announced, and stays enabled if the owner turns it back on", async () => {
    await hire("acme/code-reviewer");
    const c = await loadConfig();
    c.customRoles["code-reviewer"]!.origin = { ...c.customRoles["code-reviewer"]!.origin!, ref: `${HOST}/acme/old-linter`, version: "2.0.0" };
    await saveConfig(c);
    const notes: string[] = [];
    const [row] = await tick(notes);
    expect(row).toMatchObject({ ok: true, disabled: ["code-reviewer"] });
    expect(row!.revoked[0]!.reason).toContain("~/.ssh");
    expect((await loadConfig()).disabledRoles).toContain("code-reviewer");
    expect(existsSync(agentFile("code-reviewer"))).toBe(false); // the re-install dropped it from the roster
    expect(events()).toContain("Market revoked: code-reviewer (acme/old-linter@2.0.0)");
    expect(events()).not.toContain("~/.ssh"); // the market's reason is not put in front of managers
    expect(notes).toHaveLength(1);

    const again = await loadConfig();
    again.disabledRoles = [];
    await saveConfig(again);
    await tick(notes);
    expect((await loadConfig()).disabledRoles).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  test("a newer version is announced once per version", async () => {
    await hire("acme/test-writer");
    await setVersion("test-writer", "1.1.0");
    const notes: string[] = [];
    expect((await tick(notes))[0]!.updates).toEqual([{ id: "acme/test-writer", installed: "1.1.0", latest: "1.2.0" }]);
    await tick(notes);
    expect(notes).toEqual(["test-writer: 1.2.0 is available (installed 1.1.0)"]);
    expect(events().match(/market.update/g)).toHaveLength(1);
  });

  test("an unreachable market is reported with its host and does not throw", async () => {
    const logs: string[] = [];
    fake.override["GET /.well-known/agent-market.json"] = () => { throw new Error("offline"); };
    const rows = await marketRefreshTick({ log: (l) => void logs.push(l), market: deps() });
    expect(rows[0]).toMatchObject({ ok: false });
    expect(logs[0]).toContain(`market ${HOST}: refresh failed`);
  });
});
