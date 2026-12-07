import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { applyConfig, configEtag } from "../src/config/config.apply.ts";
import { configPath, loadConfig, saveConfig } from "../src/config/config.store.ts";
import { readText } from "../src/install/install.target.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { freeDivisionId, packHireBuild, planPackHire } from "../src/market/market.pack.ts";
import { packRemoveBuild } from "../src/market/market.pack.remove.ts";
import { fakeMarket, json, pinned, readJsonFixture } from "./market.fixture.ts";
import { servePack } from "./market.pack.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PACK = "acme/review-team";
let fake = fakeMarket();
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-08-01T12:00:00Z") });
const etag = async () => configEtag(await readText(configPath()));

async function hirePack(o: { divisionId?: string } = {}) {
  const plan = await planPackHire(pinned(), PACK, o, deps());
  const { build, done } = packHireBuild(plan);
  await applyConfig(build);
  return { plan, done };
}
async function remove(id: string, fire: boolean) {
  const { build, done } = packRemoveBuild(id, fire);
  await applyConfig(build);
  return done;
}

beforeEach(async () => {
  fake = fakeMarket();
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
  await addMarketEntry(pinned());
});

describe("hire a division pack", () => {
  test("hires every member and creates the division with its provenance, in pack order", async () => {
    const { done } = await hirePack();
    expect(done).toMatchObject({ divisionId: "review-team", hired: ["code-reviewer", "test-writer"], reused: [] });
    const c = await loadConfig();
    const d = c.divisions!.list[0]!;
    expect(d).toMatchObject({ id: "review-team", name: "Review Team", manager: "manager", roster: ["code-reviewer", "test-writer"] });
    expect(d.rules).toContain("Reviewer reports first");
    expect(d.pack).toEqual({ ref: "market.example.com/acme/review-team", version: "1.0.0", hiredAt: "2026-08-01T12:00:00.000Z", hired: ["code-reviewer", "test-writer"] });
    expect(c.customRoles["test-writer"]!.origin).toMatchObject({ source: "market", version: "1.2.0" });
  });

  test("a member already hired is reused at its version; a planning pass writes nothing", async () => {
    const one = await planHire(pinned(), "acme/code-reviewer", {}, deps());
    await applyConfig(marketHireBuild(one).build);
    const c = await loadConfig();
    c.customRoles["code-reviewer"]!.origin!.version = "0.9.0";
    await saveConfig(c);
    const before = await etag();
    const plan = await planPackHire(pinned(), PACK, {}, deps());
    expect(await etag()).toBe(before);
    expect(plan.members[0]).toMatchObject({ action: "reuse", name: "code-reviewer", version: "0.9.0", note: "reuse v0.9.0 (pack pins v1.0.0)" });
    const { done } = await hirePack();
    expect(done).toMatchObject({ hired: ["test-writer"], reused: ["code-reviewer"] });
    expect((await loadConfig()).customRoles["code-reviewer"]!.origin!.version).toBe("0.9.0");
  });

  test("a local agent with the same name moves the hire to name-author", async () => {
    const c = await loadConfig();
    c.customRoles["test-writer"] = { description: "mine", tier: "work", prompt: "p", tools: ["Read"] } as never;
    await saveConfig(c);
    const { done } = await hirePack();
    expect(done.hired).toEqual(["code-reviewer", "test-writer-acme"]);
  });

  test("a taken division id is a 409 that suggests a free one; the default id skips to -2", async () => {
    await hirePack();
    await expect(planPackHire(pinned(), PACK, { divisionId: "review-team" }, deps())).rejects.toThrow(/already exists; try "review-team-2"/);
    const c = await loadConfig();
    for (const n of ["code-reviewer", "test-writer"]) delete c.customRoles[n]; // the second hire needs free names
    c.divisions!.list[0]!.roster = [];
    await saveConfig(c);
    expect((await planPackHire(pinned(), PACK, {}, deps())).divisionId).toBe("review-team-2");
  });

  test.each([
    ["a forged pack", async () => servePack(fake, () => {}, { forge: true }), /signature is not valid/],
    ["a revoked member", async () => servePack(fake, (m) => { m.members[0] = { id: "acme/old-linter", version: "2.0.0", sha256: "9cba83bd2d2bfea434468c0348aacdf9dea741a48d20e49775414c974007ba47" }; }), /revoked/],
    ["a member whose sha256 differs from the pack's", async () => servePack(fake, (m) => { m.members[1]!.sha256 = "0".repeat(64); }), /differs from the one the pack pins/],
  ])("%s is refused and the config does not change", async (_n, arrange, message) => {
    await arrange();
    const before = await etag();
    await expect(planPackHire(pinned(), PACK, {}, deps())).rejects.toThrow(message);
    expect(await etag()).toBe(before);
  });
});

describe("hire refusals and rollback", () => {
  test("a pack served under another id or version is refused", async () => {
    fake.override["GET /v1/packs/acme/review-team/versions/1.0.0"] = json(readJsonFixture("api/v1/packs/evil/forged-pack/versions/1.0.0.json"));
    await expect(planPackHire(pinned(), PACK, {}, deps())).rejects.toThrow(/the manifest is for evil\/forged-pack@1.0.0/);
  });

  test("a pack signed under a key the market never listed is refused", async () => {
    await servePack(fake, (m) => { m.keyId = "ghost-2026"; }, { signAs: "test-2026-b" });
    await expect(planPackHire(pinned(), PACK, {}, deps())).rejects.toThrow(/unknown signing key "ghost-2026"/);
  });

  test("a failure after the members were added leaves nothing behind", async () => {
    const plan = await planPackHire(pinned(), PACK, {}, deps());
    const c = await loadConfig();
    c.divisions = { list: [{ id: "review-team", name: "Taken", purpose: "", manager: "manager", roster: [] }] }; // appears after the plan
    await saveConfig(c);
    const before = await etag();
    await expect(applyConfig(packHireBuild(plan).build)).rejects.toThrow(/already exists/);
    expect(await etag()).toBe(before);
    expect((await loadConfig()).customRoles["test-writer"]).toBeUndefined();
  });

  test("the dry run reports what the real hire would refuse (no enabled manager, reserved id)", async () => {
    await expect(planPackHire(pinned(), PACK, { divisionId: "default" }, deps())).rejects.toThrow(/reserved/);
    const c = await loadConfig();
    c.disabledRoles.push("manager");
    await saveConfig(c);
    await expect(planPackHire(pinned(), PACK, {}, deps())).rejects.toThrow(/manager "manager" is not an enabled role/);
  });

  test("the default division id fits the id rules", () => {
    const c = {} as never;
    expect(freeDivisionId(c, "a/" + "x".repeat(40))).toBe("x".repeat(31));
    expect(freeDivisionId(c, "a/default")).toBe("default-2");
    expect(() => freeDivisionId(c, "a/9lives")).toThrow(/invalid division id/);
    const full = { divisions: { list: [{ id: "x".repeat(31) }] } } as never;
    expect(freeDivisionId(full, "a/" + "x".repeat(40))).toBe("x".repeat(29) + "-2");
  });
});

describe("remove a division", () => {
  test("without fireHired the agents stay", async () => {
    await hirePack();
    expect(await remove("review-team", false)).toEqual({ fired: [], kept: [] });
    const c = await loadConfig();
    expect(c.divisions?.list).toEqual([]); // only Default's stored team is left
    expect(Object.keys(c.customRoles)).toEqual(["code-reviewer", "test-writer"]);
  });

  test("fireHired fires the pack's agents but keeps one on another roster and one that was edited", async () => {
    await hirePack();
    const c = await loadConfig();
    c.divisions!.list.push({ id: "other", name: "Other", purpose: "", manager: "manager", roster: ["code-reviewer"] });
    await saveConfig(c);
    const done = await remove("review-team", true);
    expect(done.fired).toEqual(["test-writer"]);
    expect(done.kept).toEqual([{ name: "code-reviewer", why: 'still on the "other" division' }]);
    expect(existsSync(join(ctx.claude, "agents", "test-writer.md"))).toBe(false);

    await hirePack({ divisionId: "again" });
    const e = await loadConfig();
    e.customRoles["test-writer"]!.prompt = "edited by the owner";
    e.divisions!.list = e.divisions!.list.filter((d) => d.id === "again");
    await saveConfig(e);
    const second = await remove("again", true);
    expect(second.kept).toEqual([{ name: "test-writer", why: "edited after it was hired" }]);
    expect(second.fired).toEqual([]); // the reused code-reviewer was not hired by this pack
  });

  test("fireHired keeps a hand-made agent that took a fired name", async () => {
    await hirePack();
    const c = await loadConfig();
    c.customRoles["test-writer"] = { description: "mine", tier: "work", prompt: "p", tools: ["Read"] } as never;
    await saveConfig(c);
    const done = await remove("review-team", true);
    expect(done.kept).toEqual([{ name: "test-writer", why: "no longer a hire from this market" }]);
    expect((await loadConfig()).customRoles["test-writer"]!.prompt).toBe("p");
  });

  test("fireHired on a division that did not come from a pack is refused", async () => {
    const c = await loadConfig();
    c.divisions = { list: [{ id: "mine", name: "Mine", purpose: "", manager: "manager", roster: [] }] };
    await saveConfig(c);
    await expect(remove("mine", true)).rejects.toThrow(/did not come from a market pack/);
  });
});

describe("hire a division with a roster", () => {
  const roster = (...extra: unknown[]) => [
    { name: "code-reviewer", source: "packaged", listingId: "acme/code-reviewer", version: "1.0.0" },
    { name: "test-writer", source: "packaged", listingId: "acme/test-writer", version: "1.2.0" },
    ...extra,
  ];

  test("bundled and Claude Code members are added by name next to the packaged ones, in roster order", async () => {
    await servePack(fake, () => {}, { roster: roster({ name: "architect", source: "bundled", version: "1.0.0" }, { name: "Explore", source: "claude-code" }) });
    const { done } = await hirePack();
    expect(done.warnings).toEqual([]);
    expect((await loadConfig()).divisions!.list[0]!.roster).toEqual(["code-reviewer", "test-writer", "architect", "Explore"]);
  });

  test("a bundled member this claude-manager lacks or is too old for warns, the hire goes on without it, and the warning stays on the division", async () => {
    await servePack(fake, () => {}, { roster: roster({ name: "ghost-bundled", source: "bundled", version: "1.0.0" }, { name: "architect", source: "bundled", version: "99.0.0" }) });
    const plan = await planPackHire(pinned(), PACK, {}, deps());
    expect(plan.warnings).toEqual([
      "ghost-bundled: not found in this claude-manager; update to ≥1.0.0",
      expect.stringMatching(/^architect: this claude-manager \(.+\) is older than 99\.0\.0.*update to ≥99\.0\.0$/),
    ]);
    const { build, done } = packHireBuild(plan);
    await applyConfig(build);
    const d = (await loadConfig()).divisions!.list[0]!;
    expect(d.roster).toEqual(["code-reviewer", "test-writer", "architect"]);
    expect(d.pack!.warnings).toEqual(done.warnings);
    expect(d.pack!.warnings).toHaveLength(2);
  });

  test("an older division without a roster hires its members only, with no warnings", async () => {
    const { plan, done } = await hirePack();
    expect(plan.warnings).toEqual([]);
    const d = (await loadConfig()).divisions!.list[0]!;
    expect(d.roster).toEqual(["code-reviewer", "test-writer"]);
    expect(d.pack!.warnings).toBeUndefined();
    expect(done.warnings).toEqual([]);
  });

  test("a malformed roster is refused", async () => {
    await servePack(fake, () => {}, { roster: [{ name: "x", source: "elsewhere" }] });
    await expect(planPackHire(pinned(), PACK, {}, deps())).rejects.toThrow(/roster: entry 0 needs a name and a known source/);
  });
});
