import { beforeEach, describe, expect, test } from "bun:test";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { removeMarketToken, saveMarketToken } from "../src/market/market.credentials.ts";
import { previewAgentPublish, publishAgent, type PublishOptions } from "../src/market/market.publish.ts";
import { findPublished } from "../src/market/market.published.ts";
import { fakeMarket, MARKET_URL, pinned } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN, type AuthorState } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake = fakeMarket();
let market: AuthorState;
const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-12-06T10:00:00Z") });
const ROLE = { tier: "work" as const, description: "Writes focused unit tests. Use when a change needs tests.", tools: ["Read", "Grep", "Edit"], prompt: "Write the smallest test that fails without the change." };

async function setRole(patch: Partial<typeof ROLE> = {}) {
  const c = await loadConfig();
  await saveConfig({ ...c, customRoles: { ...c.customRoles, "test-writer": { ...ROLE, ...patch } } });
}
async function publish(opts: PublishOptions = {}) {
  const p = await previewAgentPublish(pinned(), "test-writer", opts, deps());
  return { preview: p, result: await publishAgent(pinned(), "test-writer", { ...opts, previewSha: p.previewSha }, deps()) };
}

beforeEach(async () => {
  fake = fakeMarket();
  market = authorMarket(fake);
  saveMarketToken(MARKET_URL, TOKEN, HANDLE);
  await setRole();
});

describe("publish one agent", () => {
  test("publish, then an update, then nothing to publish", async () => {
    const first = await publish();
    expect(first.preview).toMatchObject({ action: "create", version: "1.0.0", ok: true, id: null, lint: { ok: true } });
    expect(first.result).toEqual({ outcome: "published", id: "ana/test-writer", version: "1.0.0", status: "listed", warnings: [] });
    expect(findPublished(MARKET_URL, "agent", "test-writer")).toMatchObject({ id: "ana/test-writer", version: "1.0.0", status: "listed" });
    const create = JSON.parse(fake.calls.find((c) => c.key === "POST /v1/agents")!.body!);
    expect(create).toMatchObject({ slug: "test-writer", title: "Test writer", category: "general", license: "MIT" });

    await setRole({ prompt: "Write the smallest failing test first." });
    expect((await publish()).result).toMatchObject({ outcome: "published", version: "1.0.1" });
    await setRole({ prompt: "Write the smallest failing test first.", tools: ["Read", "Grep", "Edit", "Bash"] });
    expect((await publish()).result).toMatchObject({ outcome: "published", version: "1.1.0" });

    const again = await publish();
    expect(again.preview).toMatchObject({ action: "unchanged", version: "1.1.0", lint: null });
    expect(again.result).toEqual({ outcome: "unchanged", id: "ana/test-writer", version: "1.1.0" });
    expect(market.agents.get("test-writer")!.map((v) => v.version)).toEqual(["1.0.0", "1.0.1", "1.1.0"]);
  });

  test("the token is only ever in the Authorization header: never in a preview, result, URL or body", async () => {
    const { preview, result } = await publish();
    expect(JSON.stringify([preview, result])).not.toContain(TOKEN);
    for (const c of fake.calls) {
      expect(c.key.includes(TOKEN) || (c.body ?? "").includes(TOKEN)).toBe(false);
      expect(c.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("a change after the dry run is a 409 and uploads nothing", async () => {
    const p = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    await setRole({ prompt: "Something else." });
    await expect(publishAgent(pinned(), "test-writer", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ reason: "conflict", code: "preview-changed" });
    expect(market.agents.size).toBe(0);
  });

  test("the scrub refuses a home path before anything is uploaded", async () => {
    await setRole({ prompt: "Read /Users/sam/notes.md first." });
    const p = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    expect(p.ok).toBe(false);
    expect(p.scrub.map((f) => f.rule)).toEqual(["home-path"]);
    await expect(publishAgent(pinned(), "test-writer", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ code: "scrub-refused" });
    expect(fake.calls.some((c) => c.key === "POST /v1/agents")).toBe(false);
  });

  test("the market lint refuses an agent without a tools list", async () => {
    await setRole({ tools: undefined });
    const p = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    expect(p.lint?.issues.map((i) => i.code)).toEqual(["missing_tools"]);
    await expect(publishAgent(pinned(), "test-writer", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ code: "lint-refused" });
  });

  test("no token: the dry run works without the market lint, publishing says how to add one", async () => {
    removeMarketToken(MARKET_URL);
    const p = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    expect([p.lint, p.ok]).toEqual([null, true]);
    await expect(publishAgent(pinned(), "test-writer", { previewSha: p.previewSha }, deps())).rejects.toMatchObject({ code: "no-token" });
    expect(fake.calls).toEqual([]);
  });

  test("slug_taken offers a link; linking adopts an identical file and publishes a different one on top", async () => {
    market.seed("test-writer", [{ version: "2.3.0", agentMd: "old", review: null }]);
    const taken = await publish();
    expect(taken.result).toEqual({ outcome: "slug_taken", slug: "test-writer", id: "ana/test-writer" });
    expect(findPublished(MARKET_URL, "agent", "test-writer")).toBeUndefined();

    const linked = await publish({ link: true });
    expect(linked.preview).toMatchObject({ action: "update", id: "ana/test-writer", linking: true, version: "2.3.1" }); // the dry run shows what really goes up
    expect(linked.result).toMatchObject({ outcome: "published", id: "ana/test-writer", version: "2.3.1" });
    expect(findPublished(MARKET_URL, "agent", "test-writer")).toMatchObject({ version: "2.3.1", status: "listed" });
  });

  test("linking to a hand-built copy with the same file saves the link and uploads nothing", async () => {
    const { agentMd } = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    market.seed("test-writer", [{ version: "1.4.0", agentMd, review: null }]);
    const linked = await publish({ link: true });
    expect(linked.preview).toMatchObject({ action: "unchanged", linking: true, version: "1.4.0" });
    expect(linked.result).toEqual({ outcome: "unchanged", id: "ana/test-writer", version: "1.4.0" });
    expect(market.agents.get("test-writer")).toHaveLength(1);
    expect((await publish()).preview.action).toBe("unchanged");
  });

  test("version_exists: our own file is read back and adopted; another file names the market's latest", async () => {
    await publish();
    await setRole({ prompt: "v2" });
    const { agentMd } = await previewAgentPublish(pinned(), "test-writer", {}, deps());
    market.agents.get("test-writer")!.push({ version: "1.0.1", agentMd, review: null }); // a run that saved nothing
    expect((await publish()).result).toMatchObject({ outcome: "published", version: "1.0.1" });

    await setRole({ prompt: "v3" });
    market.agents.get("test-writer")!.push({ version: "1.0.2", agentMd: "made elsewhere", review: null });
    await expect(publish()).rejects.toMatchObject({ code: "version-exists" });
    expect((await publish()).result).toMatchObject({ outcome: "published", version: "1.0.3" });
  });

  test("a version queued for review is saved as review; a 429 names the wait", async () => {
    market.reviewNext = 1;
    expect((await publish()).result).toMatchObject({ outcome: "published", status: "review" });
    expect(findPublished(MARKET_URL, "agent", "test-writer")?.status).toBe("review");
    await setRole({ prompt: "v2" });
    market.limitNext = 1;
    await expect(publish()).rejects.toMatchObject({ code: "rate-limited", message: expect.stringContaining("try again in 180s") });
  });

  test("linking keeps the tools/tier rule against the market's file: new tools bump minor", async () => {
    market.seed("test-writer", [{ version: "2.3.0", agentMd: "---\nname: test-writer\ndescription: \"Writes focused unit tests. Use when a change needs tests.\"\nmodel: sonnet\ntools: Read\n---\nOld prompt.\n", review: null }]);
    expect((await publish({ link: true })).preview.version).toBe("2.4.0");
  });

  test("a mixed-case handle: create, the link is saved lowercased, a rerun reports unchanged", async () => {
    fake = fakeMarket();
    market = authorMarket(fake, "AnaDev");
    saveMarketToken(MARKET_URL, TOKEN, "AnaDev");
    expect((await publish()).result).toMatchObject({ outcome: "published", id: "anadev/test-writer", version: "1.0.0" });
    expect(findPublished(MARKET_URL, "agent", "test-writer")).toMatchObject({ id: "anadev/test-writer", version: "1.0.0" });
    expect((await publish()).result).toEqual({ outcome: "unchanged", id: "anadev/test-writer", version: "1.0.0" });
    await setRole({ prompt: "v2" });
    expect((await publish()).result).toMatchObject({ outcome: "published", id: "anadev/test-writer", version: "1.0.1" });
  });

  test("a mixed-case handle links to its existing agent", async () => {
    fake = fakeMarket();
    market = authorMarket(fake, "AnaDev");
    saveMarketToken(MARKET_URL, TOKEN, "AnaDev");
    market.seed("test-writer", [{ version: "1.0.0", agentMd: "old", review: null }]);
    expect((await publish({ link: true })).result).toMatchObject({ outcome: "published", id: "anadev/test-writer", version: "1.0.1" });
  });

  test("tags and category are scrubbed too", async () => {
    const p = await previewAgentPublish(pinned(), "test-writer", { tags: ["ana@example.com"] }, deps());
    expect(p.scrub.map((f) => `${f.where}:${f.rule}`)).toEqual(["listing.tags:email"]);
  });

  test("create succeeds, the version upload gets a 429: the link is kept and the rerun uploads 1.0.0 onto it", async () => {
    const create = fake.override["POST /v1/agents"] as (u: URL, i?: RequestInit) => Response;
    fake.override["POST /v1/agents"] = (u, i) => { const r = create(u, i); market.limitNext = 1; return r; }; // the create passes, the version after it is limited
    await expect(publish()).rejects.toMatchObject({ code: "rate-limited" });
    expect(findPublished(MARKET_URL, "agent", "test-writer")).toMatchObject({ id: "ana/test-writer", version: "0.0.0", sha256: "" });
    const again = await publish();
    expect(again.preview).toMatchObject({ action: "update", id: "ana/test-writer", version: "1.0.0" });
    expect(again.result).toMatchObject({ outcome: "published", id: "ana/test-writer", version: "1.0.0" });
    expect(fake.calls.filter((c) => c.key === "POST /v1/agents")).toHaveLength(1);
  });

  test("a listing with no version yet and no local link: --link links it at 0.0.0 and uploads 1.0.0", async () => {
    market.seed("test-writer", []);
    expect((await publish()).result).toMatchObject({ outcome: "slug_taken" });
    const linked = await publish({ link: true });
    expect(linked.preview).toMatchObject({ action: "update", linking: true, id: "ana/test-writer", version: "1.0.0" });
    expect(linked.result).toMatchObject({ outcome: "published", version: "1.0.0" });
  });

  test("a preset is refused", async () => {
    await expect(previewAgentPublish(pinned(), "manager", {}, deps())).rejects.toMatchObject({ code: "not-publishable" });
  });
});
