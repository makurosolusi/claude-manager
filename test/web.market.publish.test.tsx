import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentPreview } from "../src/market/market.publish.ts";
import type { PackPreview } from "../src/market/market.publish.pack.ts";
import type { MarketView } from "../src/server/market.types.ts";
import { PublishedBadgeView } from "../src/web/components/market.publish.button.tsx";
import { errText } from "../src/web/components/market.publish.dialog.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { AgentReview, PackReview } from "../src/web/components/market.publish.review.tsx";
import { MarketTokenField } from "../src/web/components/market.token.field.tsx";
import { badgeOf, outcomeOf, publishBody, waitText, type PublishedBadge, type PublishedResponse } from "../src/web/lib/market.publish.ts";

// test-only fixtures
const noop = () => {};
const badge = (state: PublishedBadge["state"]): PublishedBadge => ({ kind: "agent", local: "test-writer", id: "ana/test-writer", version: "1.2.0", state, latestVersion: "1.2.0", url: "https://m.example/agents/ana/test-writer" });
const preview = (over: Partial<AgentPreview> = {}): AgentPreview => ({
  market: "https://m.example", local: "test-writer", slug: "test-writer", id: null, action: "create", version: "1.0.0", agentMd: "---\nname: test-writer\n---\nWrite tests.\n",
  listing: { title: "Test writer", summary: "s", category: "general", tags: [], license: "MIT" }, changelog: "", lint: { ok: true, error: null, issues: [], reviewReasons: [], quality: 70 },
  scrub: [], files: [], ok: true, previewSha: "x", tools: ["Read"], tier: "work", linking: false, remoteStatus: null, ...over,
});
const market = (token: MarketView["token"]): MarketView => ({ name: "Acme", url: "https://m.example", host: "m.example", keyId: "k", fingerprint: "AB", addedAt: "2026-01-01T00:00:00Z", fetchedAt: null, agents: 1, token });

describe("badge states", () => {
  test("published, changed, review and missing each have a label and a tone; never published has none", () => {
    expect(badgeOf(badge("published"))).toEqual({ label: "Published v1.2.0", tone: "success" });
    expect(badgeOf(badge("changed"))).toEqual({ label: "Changed since v1.2.0", tone: "info" });
    expect(badgeOf(badge("review"))).toEqual({ label: "In review v1.2.0", tone: "warning" });
    expect(badgeOf(badge("missing"))).toEqual({ label: "Not on the market any more", tone: "danger" });
    expect(badgeOf(undefined)).toBeNull();
  });

  test("the badge links to the listing and only shows for its own target", () => {
    const data: PublishedResponse = { market: "https://m.example", items: [badge("review")], token: { set: true, last4: null, handle: null }, stale: false };
    const html = renderToStaticMarkup(<PublishedBadgeView data={data} target={{ kind: "agent", local: "test-writer" }} />);
    expect(html).toContain("In review v1.2.0");
    expect(html).toContain('href="https://m.example/agents/ana/test-writer"');
    expect(renderToStaticMarkup(<PublishedBadgeView data={data} target={{ kind: "pack", local: "test-writer" }} />)).toBe("");
  });
});

describe("outcomes", () => {
  test("review pending, rate limited with the wait, and the slug-taken link offer", () => {
    expect(outcomeOf({ outcome: "pending", waiting: ["a", "b"] })).toMatchObject({ tone: "warning", text: expect.stringContaining("Waiting for review (2): a, b") });
    expect(outcomeOf({ outcome: "rate_limited", retryAfterSec: 180, published: ["a"] })).toMatchObject({ wait: 180, text: expect.stringContaining("Already up: a") });
    expect(outcomeOf({ outcome: "slug_taken", slug: "x", id: "ana/x" })).toMatchObject({ link: true });
    expect(outcomeOf({ outcome: "published", id: "ana/x", version: "1.0.0", status: "review", warnings: [] }).text).toContain("waiting for review");
    expect(waitText(180)).toBe("3 min");
    expect(errText(new ApiWriteError("POST", "/api/market/publish", 409, "publish x: POST m/v1/agents: HTTP 429 rate_limited: Rate limit; try again in 180s", "rate-limited"))).toBe("The market asked to slow down. Try again in 3 min. Nothing was lost; publishing again continues.");
    expect(errText(new ApiWriteError("POST", "/api/market/publish", 400, "slug: bad"))).toBe("slug: bad");
    expect(waitText(45)).toBe("45 s");
  });

  test("the body sends only filled fields; divisions carry no title or summary", () => {
    const f = { slug: "", title: " T ", summary: "", category: "", tags: "a, b,", license: "", changelog: "", major: true, market: "https://m.example" };
    expect(publishBody({ kind: "agent", local: "x" }, f, { dryRun: true })).toEqual({ agent: "x", market: "https://m.example", slug: undefined, category: undefined, license: undefined, changelog: undefined, title: "T", summary: undefined, tags: ["a", "b"], major: true, dryRun: true });
    expect(publishBody({ kind: "pack", local: "qa" }, f)).not.toHaveProperty("title");
  });
});

describe("review", () => {
  test("lint, scrub refusals, the exact file and the diff against the last publish", () => {
    const html = renderToStaticMarkup(<AgentReview p={preview({ action: "update", id: "ana/test-writer", version: "1.0.1", scrub: [{ level: "refuse", rule: "home-path", where: "agent.md", line: 4, excerpt: "Read /Users/sam/x" }] })} previous={"---\nname: test-writer\n---\nOld.\n"} />);
    expect(html).toContain("Market check passed (quality 70/100)");
    expect(html).toContain("Remove home path");
    expect(html).toContain("Changes since the last publish");
    expect(html).toContain("Write tests.");
    expect(renderToStaticMarkup(<AgentReview p={preview({ lint: null })} previous={null} />)).toContain("did not run");
  });

  test("a division lists the whole team with its source labels", () => {
    const p: PackPreview = { market: "https://m.example", divisionId: "qa", slug: "qa", id: null, action: "create", version: "1.0.0", name: "QA", purpose: "p", rules: "", members: [preview()], roster: [{ name: "analyst", source: "packaged", listingId: "ana/analyst", version: "1.0.0" }, { name: "architect", source: "bundled", version: "3.14.0" }, { name: "Explore", source: "claude-code" }], notIncluded: [{ name: "hired-one", reason: "hired from elsewhere" }], warnings: ["the custom manager \"x\" is not carried"], scrub: [], ok: true, previewSha: "y" };
    const html = renderToStaticMarkup(<PackReview p={p} />);
    for (const label of ["Packaged", "Included with claude-manager", "Built into Claude Code"]) expect(html).toContain(label);
    expect(html).toContain("Left out: hired-one (hired from elsewhere)");
    expect(html).toContain("is not carried");
  });
});

describe("token field", () => {
  test("shows set, handle and last4; privacy mode's nulls show only Saved; never an input value", () => {
    expect(renderToStaticMarkup(<MarketTokenField market={market({ set: true, last4: "cdef", handle: "ana" })} write onNotice={noop} onReload={noop} />)).toContain("Saved for @ana (…cdef)");
    const masked = renderToStaticMarkup(<MarketTokenField market={market({ set: true, last4: null, handle: null })} write onNotice={noop} onReload={noop} />);
    expect(masked).toContain("Saved</span>");
    expect(masked).toContain('type="password"');
    expect(renderToStaticMarkup(<MarketTokenField market={market({ set: false, last4: null, handle: null })} write={false} onNotice={noop} onReload={noop} />)).not.toContain("<input");
  });
});
