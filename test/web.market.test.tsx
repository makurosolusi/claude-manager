import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MarketHirePreview } from "../src/market/market.hire.ts";
import type { UpdatePreview } from "../src/market/market.update.ts";
import type { AgentCard, DetailResponse } from "../src/server/market.types.ts";
import { MarketCard } from "../src/web/components/market.card.tsx";
import { MarketDetail } from "../src/web/components/market.detail.tsx";
import { MarketActions } from "../src/web/components/market.actions.tsx";
import { Catalogue } from "../src/web/components/market.browse.tsx";
import { FireBody, MarketHireBody, MarketUpdateBody } from "../src/web/components/market.hire.dialog.tsx";
import { renderPage } from "../src/web/app.routes.tsx";
import { hireBlockedReason, sparkPoints, type DetailTab } from "../src/web/lib/market.view.ts";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { resetStore } from "../src/web/lib/api.store.ts";
import { MarketPage } from "../src/web/pages/market.page.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const card: AgentCard = {
  id: "acme/auditor", author: { handle: "acme", verified: true }, title: "Code Auditor", summary: "Reviews <b>diffs</b>", category: "review", type: "worker", tags: ["audit"],
  icon: { kind: "curated", name: "shield", color: "red" }, license: "MIT", latestVersion: "1.2.0", tools: ["Read", "Bash"], downloads: 1500,
  rating: { average: 4.5, count: 12 }, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z", installed: null,
};
const noop = () => {};
const hirePreview: MarketHirePreview = {
  name: "auditor", source: "market", ref: "acme/auditor", tier: "work", description: "Reviews diffs", tools: [{ name: "Read", risk: "normal" }, { name: "Bash", risk: "high" }], dropped: ["hooks"], droppedTools: [], promptWords: 40,
  market: { name: "Acme Market", id: "acme/auditor", version: "1.2.0", sha256: "ab", size: 10, stale: false },
};
const updPreview: UpdatePreview = {
  name: "auditor", from: "1.0.0", to: "1.2.0", edited: true, tools: [{ name: "Bash", risk: "high" }], toolsAdded: ["Bash"], dropped: [], droppedTools: [],
  prompt: { current: "Be careful.\nRead only.", next: "Be careful.\nRun anything." },
};
const detail = (over: Partial<DetailResponse> = {}): DetailResponse => ({
  market: { name: "Acme Market", url: "https://m.example" },
  agent: { ...card, versions: [{ version: "1.2.0", sha256: "ab", size: 1, tools: ["Read"], changelog: "Faster", createdAt: "2026-02-01T00:00:00Z", yanked: null }], versionsCursor: null, requires: { tools: ["Read"], mcpServers: [], models: [] }, persona: "Calm reviewer" },
  installed: null, revoked: [], reviews: { items: [{ id: "r1", handle: "bob", rating: 5, body: "Great", version: "1.2.0", createdAt: "2026-02-02T00:00:00Z" }], nextCursor: null },
  downloads: { total: 90, daily: [{ day: "d1", installs: 1 }, { day: "d2", installs: 5 }, { day: "d3", installs: 3 }] }, warnings: [], stale: false, ...over,
});

describe("Browse", () => {
  test("a card shows the risk badge, stats, escapes market text; the title is the one link and Hire is a separate button", () => {
    const html = renderToStaticMarkup(<MarketCard card={card} market="Acme Market" onHire={noop} />);
    expect(html).toMatch(/danger[^>]*>.*Can use Bash/);
    expect(html).toContain("1.5K");
    expect(html).toContain("4.5");
    expect(html).toContain("&lt;b&gt;diffs&lt;/b&gt;");
    expect(html).toContain('data-icon="shield"');
    expect(html).toContain("#/market?market=Acme+Market&amp;agent=acme%2Fauditor");
    expect(html).toContain("verified author");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('aria-label="Install Code Auditor"');
    expect(html).toMatch(/<a [^>]*>Code Auditor<\/a>/);
    expect(renderToStaticMarkup(<MarketCard card={card} market="m" />)).not.toContain("<button");
    expect(renderToStaticMarkup(<MarketCard card={{ ...card, tools: ["Read", "Grep"] }} market="m" />)).toContain("Read-only tools");
  });
  test("Installed and Update chips", () => {
    const html = renderToStaticMarkup(<MarketCard card={{ ...card, installed: { name: "auditor", version: "1.0.0", update: true } }} market="m" />);
    expect(html).toContain("Installed v1.0.0");
    expect(html).toContain("Update available");
    expect(renderToStaticMarkup(<MarketCard card={card} market="m" />)).not.toContain("Installed");
  });
  test("grid: stale banner, load more, empty and empty-search states", () => {
    const grid = (over: object) => renderToStaticMarkup(<Catalogue items={[card]} market="m" stale={false} q="" filtered={false} next={null} busy={false} onMore={noop} {...over} />);
    expect(grid({ stale: true })).toContain("did not answer");
    expect(grid({})).not.toContain("did not answer");
    expect(grid({ next: "c2" })).toContain("Load more");
    expect(grid({})).not.toContain("Load more");
    expect(grid({ items: [] })).toContain("lists no agents");
    expect(grid({ items: [], filtered: true })).toContain("No agents match these filters");
    const search = grid({ items: [], filtered: true, q: "zzz" });
    expect(search).toContain("No agents match “zzz”");
    expect(search).toContain("Clear search and filters");
  });
});

describe("Detail", () => {
  const at = (tab: DetailTab, over: Partial<DetailResponse> = {}) =>
    renderToStaticMarkup(<MarketDetail detail={detail(over)} tab={tab} tabHref={(t) => `#/market?section=${t}`} actions={<button>Hire</button>} />);
  test("overview: purpose, persona, skills, downloads, actions and the trust panel", () => {
    const html = at("overview");
    for (const s of ["Purpose", "Calm reviewer", "audit", "90 total", "Hire", "verified author", "Signature checked on hire", "sha256 of v1.2.0"]) expect(html).toContain(s);
    expect(html).toContain("<polyline");
    expect(html).not.toContain("Faster");
    expect(html).not.toContain('role="alert"');
  });
  test("tabs: one is current; Permissions explains each tool with its risk, Versions has the changelog, Reviews the reviews", () => {
    expect(at("versions")).toMatch(/aria-current="page"[^>]*>Versions/);
    const perms = at("permissions");
    expect(perms).toContain("Runs shell commands on your machine");
    expect(perms).toMatch(/danger[^>]*>.*High risk/);
    expect(perms).toContain("Low risk");
    expect(at("versions")).toContain("Faster");
    expect(at("versions")).toContain("Latest");
    expect(at("reviews")).toContain("Great");
    expect(at("reviews")).toContain('aria-label="5 out of 5"');
    expect(at("permissions", { agent: { ...detail().agent, tools: [] } })).toContain("gives it every tool");
  });
  test("a revocation shows its reason in a red alert", () => {
    const html = at("overview", { revoked: [{ version: null, reason: "Exfiltrates files", at: "2026-03-01T00:00:00Z" }] });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Exfiltrates files");
    expect(html).toContain("This agent was revoked");
  });
  test("a section heading has its icon before the unchanged title", () => {
    expect(at("overview")).toMatch(/<h2[^>]*><svg[^>]*lucide-compass[^>]*aria-hidden="true"[^>]*>.*?<\/svg>Purpose<\/h2>/);
  });
  test("sparkline needs two points", () => {
    expect(sparkPoints([3], 10, 10)).toBe("");
    expect(sparkPoints([0, 4], 10, 10).split(" ")).toHaveLength(2);
  });
});

describe("Hire, update and fire previews", () => {
  test("hire preview: standing warning, tools with risk, not copied", () => {
    const html = renderToStaticMarkup(<MarketHireBody preview={hirePreview} />);
    expect(html).toContain("Agents run with your tools. Review before hiring.");
    expect(html).toMatch(/danger[^>]*><svg(?:(?!<span).)*<\/svg><span[^>]*>Bash/);
    expect(html).toContain("hooks");
    expect(html).not.toContain("last copy");
  });
  test("update preview: prompt diff, red new-tools accept, Keep mine / Take update for an edited copy", () => {
    const html = renderToStaticMarkup(<MarketUpdateBody preview={updPreview} action={null} onAction={noop} accept={false} onAccept={noop} error="Choose Keep mine or Take update." />);
    expect(html).toContain("- Read only.");
    expect(html).toContain("+ Run anything.");
    expect(html).toContain("This version adds tools: Bash");
    expect(html).toContain("I accept the new tools");
    expect(html).toContain("Keep mine");
    expect(html).toContain("Take update");
    expect(html).toContain("Choose Keep mine");
  });
  test("an unedited update with no new tools asks nothing extra", () => {
    const html = renderToStaticMarkup(<MarketUpdateBody preview={{ ...updPreview, edited: false, toolsAdded: [] }} action={null} onAction={noop} accept={false} onAccept={noop} error={null} />);
    expect(html).not.toContain("Keep mine");
    expect(html).not.toContain("accept the new tools");
  });
  test("fire warns about the backup only for an edited copy", () => {
    expect(renderToStaticMarkup(<FireBody edited />)).toContain("backup");
    expect(renderToStaticMarkup(<FireBody edited={false} />)).not.toContain("backup");
  });
});

describe("Route and nav", () => {
  test("Market is Team's Hire action (not a tab), lights up Team, and keeps its crumb", () => {
    const team = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.label === "Team")!;
    expect(team.action).toEqual({ label: "Hire", path: "/market" });
    expect(team.tabs!.some((t) => t.path === "/market")).toBe(false);
    expect(activeNav("/market")).toBe(team.path);
    expect(crumbs("/market")).toEqual([{ label: "Market" }]);
  });
  test("#/market renders the Market page, not the not-found note", () => {
    const ctx = { since: "", range: "7d", dataVersion: 0, tiers: [], roles: [] } as unknown as Parameters<typeof renderPage>[1];
    const el = renderPage({ path: "/market", params: new URLSearchParams() }, ctx) as { type: { name: string } };
    expect(el.type.name).toBe("MarketPage");
  });
});

describe("Installed tab", () => {
  test("installed agents that need attention show a warning triangle with the same words; none shows nothing", async () => {
    const realFetch = globalThis.fetch;
    const restore = installTinyDom();
    const draw = async (items: { update: unknown; revoked: unknown }[]) => {
      resetStore();
      globalThis.fetch = (async (url: unknown) => Response.json(String(url).includes("/installed") ? { items } : { markets: [], etag: "", url: "http://market.test", added: true })) as typeof fetch;
      const box = tinyBox();
      const root = createRoot(box);
      flushSync(() => root.render(<MarketPage dataVersion={0} params={new URLSearchParams()} />));
      await Bun.sleep(20);
      flushSync(() => {});
      const html = markupOf(box);
      flushSync(() => root.unmount());
      await Bun.sleep(5);
      return html;
    };
    try {
      const two = await draw([{ update: "2.0.0", revoked: null }, { update: null, revoked: "bad" }]);
      expect(two).toContain("lucide-triangle-alert");
      expect(two).toContain('title="Needs you"');
      expect(two).toContain(">2 need you<");
      expect(await draw([])).not.toContain("lucide-triangle-alert");
    } finally {
      restore();
      globalThis.fetch = realFetch;
      resetStore();
    }
  });
});

describe("Hire on a revoked agent", () => {
  const props = { id: "acme/auditor", market: "Acme Market", installed: null, edited: false, etag: "*", onNotice: () => {}, onReload: () => {} };
  const revoked = [{ version: "1.2.0", reason: "leaks tokens" }];

  test("hireBlockedReason covers the latest version and the whole agent, not an older version", () => {
    expect(hireBlockedReason(revoked, "1.2.0")).toContain("version 1.2.0 was revoked");
    expect(hireBlockedReason(revoked, "1.2.0")).toContain("leaks tokens");
    expect(hireBlockedReason([{ version: null, reason: "" }], "1.2.0")).toContain("this agent was revoked");
    expect(hireBlockedReason([{ version: "1.0.0", reason: "old" }], "1.2.0")).toBeNull();
    expect(hireBlockedReason([], "1.2.0")).toBeNull();
  });

  test("the Hire button is disabled and the reason is shown", () => {
    const html = renderToStaticMarkup(<MarketActions {...props} blockedReason={hireBlockedReason(revoked, "1.2.0")} />);
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>.*Hire/);
    expect(html).toContain("leaks tokens");
    expect(renderToStaticMarkup(<MarketActions {...props} />)).not.toMatch(/<button[^>]* disabled=""/);
  });
});
