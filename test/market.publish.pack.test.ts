import { beforeEach, describe, expect, test } from "bun:test";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import type { Division } from "../src/config/config.divisions.ts";
import { saveMarketToken } from "../src/market/market.credentials.ts";
import { previewPackPublish, publishDivision, type PackPublishOptions } from "../src/market/market.publish.pack.ts";
import { findPublished } from "../src/market/market.published.ts";
import { fakeMarket, MARKET_URL, pinned } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN, type AuthorState } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake = fakeMarket();
let market: AuthorState;
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-06T10:00:00Z") });
const role = (what: string, tools = ["Read", "Grep"]) => ({ tier: "work" as const, description: `${what}. Use when the team needs it done well.`, tools, prompt: `You do ${what.toLowerCase()}.` });
const QA: Division = { id: "qa", name: "QA team", purpose: "Find bugs before release", manager: "manager", roster: ["bug-hunter", "test-writer", "Explore"], rules: "Hunter reports first." };

async function setup(division: Partial<Division> = {}, roles: Record<string, ReturnType<typeof role>> = {}) {
  const c = await loadConfig();
  await saveConfig({
    ...c,
    customRoles: { "bug-hunter": role("Bug hunting"), "test-writer": role("Test writing", ["Read", "Edit"]), ...roles },
    divisions: { list: [{ ...QA, ...division }] },
  });
}
async function publish(opts: PackPublishOptions = {}) {
  const p = await previewPackPublish(pinned(), "qa", opts, deps());
  return { preview: p, result: await publishDivision(pinned(), "qa", { ...opts, previewSha: p.previewSha }, deps()) };
}

beforeEach(async () => {
  fake = fakeMarket();
  market = authorMarket(fake);
  saveMarketToken(MARKET_URL, TOKEN, HANDLE);
  await setup();
});

describe("publish a division as a pack", () => {
  test("members one by one, then the pack pinning their versions; the whole team travels as roster", async () => {
    const { preview, result } = await publish();
    expect(preview).toMatchObject({ action: "create", version: "1.0.0", slug: "qa", ok: true, notIncluded: [], warnings: [] });
    expect(preview.roster.map((r) => [r.name, r.source])).toEqual([["bug-hunter", "packaged"], ["test-writer", "packaged"], ["Explore", "claude-code"]]);
    expect(preview.members.map((m) => m.local)).toEqual(["bug-hunter", "test-writer"]);
    expect(result).toEqual({ outcome: "published", id: "ana/qa", version: "1.0.0", members: ["bug-hunter", "test-writer"] });
    expect(market.packs[0]!.body).toMatchObject({
      slug: "qa", version: "1.0.0", name: "QA team", purpose: "Find bugs before release", rules: "Hunter reports first.", category: "general",
      members: [{ id: "ana/bug-hunter", version: "1.0.0" }, { id: "ana/test-writer", version: "1.0.0" }],
      roster: [
        { name: "bug-hunter", source: "packaged", listingId: "ana/bug-hunter", version: "1.0.0" },
        { name: "test-writer", source: "packaged", listingId: "ana/test-writer", version: "1.0.0" },
        { name: "Explore", source: "claude-code" },
      ],
    });
    const writes = fake.calls.filter((c) => c.key.startsWith("POST /v1/agents") || c.key === "POST /v1/packs").map((c) => c.key);
    expect(writes.at(-1)).toBe("POST /v1/packs");
    expect(findPublished(MARKET_URL, "pack", "qa")).toMatchObject({ id: "ana/qa", version: "1.0.0", members: ["bug-hunter", "test-writer"] });

    expect((await publish()).result).toEqual({ outcome: "unchanged", id: "ana/qa", version: "1.0.0" });
    await setup({}, { "test-writer": role("Test writing", ["Read", "Edit", "Bash"]) });
    const update = await publish();
    expect(update.result).toMatchObject({ outcome: "published", version: "1.0.1", members: ["test-writer"] });
    expect(market.packs[1]!.body.members).toEqual([{ id: "ana/bug-hunter", version: "1.0.0" }, { id: "ana/test-writer", version: "1.1.0" }]);
    expect(market.packs[1]!.body.category).toBeUndefined();
  });

  test("review pending: stops with the waiting members and no pack; a rerun after approval resumes and posts the pack", async () => {
    market.reviewNext = 1;
    expect((await publish()).result).toEqual({ outcome: "pending", waiting: ["bug-hunter"] });
    expect(market.packs).toHaveLength(0);
    expect(findPublished(MARKET_URL, "agent", "bug-hunter")?.status).toBe("review");

    expect((await publish()).result).toEqual({ outcome: "pending", waiting: ["bug-hunter"] });
    market.agents.get("bug-hunter")!.at(-1)!.review = "approved";
    expect((await publish()).result).toEqual({ outcome: "published", id: "ana/qa", version: "1.0.0", members: [] });
    expect(findPublished(MARKET_URL, "agent", "bug-hunter")?.status).toBe("listed");
    expect(market.agents.get("bug-hunter")).toHaveLength(1);
  });

  test("a rejected member stops the run and names it", async () => {
    market.reviewNext = 1;
    await publish();
    market.agents.get("bug-hunter")!.at(-1)!.review = "rejected";
    await expect(publish()).rejects.toMatchObject({ code: "review-rejected" });
  });

  test("one lint failure anywhere uploads nothing", async () => {
    await setup({}, { "test-writer": { ...role("Test writing"), prompt: "Mail ana@example.com when done." } });
    const p = await previewPackPublish(pinned(), "qa", {}, deps());
    expect(p.ok).toBe(false);
    await expect(publishDivision(pinned(), "qa", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ code: "lint-refused", message: expect.stringContaining("nothing was uploaded") });
    expect(market.agents.size).toBe(0);
  });

  test("a 429 stops with Retry-After and what went up; the rerun resumes", async () => {
    let n = 0;
    const create = fake.override["POST /v1/agents"] as (u: URL, i?: RequestInit) => Response;
    fake.override["POST /v1/agents"] = (u, i) => (++n === 2 ? (market.limitNext = 1, create(u, i)) : create(u, i));
    expect((await publish()).result).toEqual({ outcome: "rate_limited", retryAfterSec: 180, published: ["bug-hunter"] });
    expect((await publish()).result).toMatchObject({ outcome: "published", members: ["test-writer"] });
  });

  test("a custom manager is not carried (warned); a division with none of the owner's agents is refused", async () => {
    await setup({ manager: "bug-hunter" });
    expect((await previewPackPublish(pinned(), "qa", {}, deps())).warnings[0]).toContain('custom manager "bug-hunter" is not carried');
    await setup({ roster: ["Explore"] });
    await expect(previewPackPublish(pinned(), "qa", {}, deps())).rejects.toMatchObject({ code: "no-members" });
    await expect(previewPackPublish(pinned(), "nope", {}, deps())).rejects.toMatchObject({ reason: "not_found" });
  });

  test("a division hired from a market pack is not publishable", async () => {
    await setup({ pack: { ref: "market.example.com/bob/qa", version: "1.0.0", hiredAt: "2026-01-01T00:00:00Z", hired: [] } });
    await expect(previewPackPublish(pinned(), "qa", {}, deps())).rejects.toMatchObject({ reason: "invalid", code: "not-publishable" });
  });

  test("a change after the dry run is a 409", async () => {
    const p = await previewPackPublish(pinned(), "qa", {}, deps());
    await setup({ rules: "Changed." });
    await expect(publishDivision(pinned(), "qa", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ code: "preview-changed" });
    expect(fake.calls.some((c) => c.key === "POST /v1/agents")).toBe(false);
  });
});
