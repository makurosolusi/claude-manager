import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MarketHirePreview } from "../src/market/market.hire.ts";
import type { UpdatePreview } from "../src/market/market.update.ts";
import type { AgentCard, DetailResponse, InstalledView, MarketView } from "../src/server/market.types.ts";
import { MarketCard } from "../src/web/components/market.card.tsx";
import { MarketDetail } from "../src/web/components/market.detail.tsx";
import { FireBody, MarketActions, MarketHireBody, MarketUpdateBody } from "../src/web/components/market.hire.dialog.tsx";
import { InstalledTab } from "../src/web/components/market.installed.tab.tsx";
import { CandidateBody, MarketsTab } from "../src/web/components/market.markets.tab.tsx";
import { renderPage } from "../src/web/app.routes.tsx";
import { Catalogue } from "../src/web/pages/market.page.tsx";
import { hireBlockedReason, sparkPoints } from "../src/web/lib/market.view.ts";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";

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
const view = (over: Partial<InstalledView> = {}): InstalledView => ({
  name: "auditor", id: "acme/auditor", market: { name: "Acme Market", url: "https://m.example" }, version: "1.0.0", latest: "1.2.0", update: false, revoked: null, edited: false, disabled: false, ...over,
});

describe("Browse", () => {
  test("a card shows the Bash risk badge, stats, escapes market text and is one link", () => {
    const html = renderToStaticMarkup(<MarketCard card={card} market="Acme Market" />);
    expect(html).toMatch(/danger[^>]*>[^<]*<span[^>]*>Can use Bash/);
    expect(html).toContain("1.5K");
    expect(html).toContain("4.5");
    expect(html).toContain("&lt;b&gt;diffs&lt;/b&gt;");
    expect(html).toContain('data-icon="shield"');
    expect(html).toContain("#/market?market=Acme+Market&amp;agent=acme%2Fauditor");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain("<button");
  });
  test("Installed and Update chips", () => {
    const html = renderToStaticMarkup(<MarketCard card={{ ...card, installed: { name: "auditor", version: "1.0.0", update: true } }} market="m" />);
    expect(html).toContain("Installed v1.0.0");
    expect(html).toContain("Update available");
    expect(renderToStaticMarkup(<MarketCard card={card} market="m" />)).not.toContain("Installed");
  });
  test("grid: stale banner, load more, empty states", () => {
    const grid = (over: object) => renderToStaticMarkup(<Catalogue items={[card]} market="m" stale={false} filtered={false} next={null} busy={false} onMore={noop} {...over} />);
    expect(grid({ stale: true })).toContain("did not answer");
    expect(grid({})).not.toContain("did not answer");
    expect(grid({ next: "c2" })).toContain("Load more");
    expect(grid({})).not.toContain("Load more");
    expect(grid({ items: [] })).toContain("lists no agents");
    expect(grid({ items: [], filtered: true })).toContain("No agents match");
  });
});

describe("Detail", () => {
  test("shows purpose, persona, tool badges, versions, reviews, sparkline and actions", () => {
    const html = renderToStaticMarkup(<MarketDetail detail={detail()} actions={<button>Hire</button>} />);
    for (const s of ["Purpose", "Calm reviewer", "Faster", "Great", "90 total", "Hire", "verified author"]) expect(html).toContain(s);
    expect(html).toMatch(/danger[^>]*>[^<]*<span[^>]*>Bash/);
    expect(html).toContain("<polyline");
    expect(html).not.toContain("role=\"alert\"");
  });
  test("a revocation shows its reason in a red alert", () => {
    const html = renderToStaticMarkup(<MarketDetail detail={detail({ revoked: [{ version: null, reason: "Exfiltrates files", at: "2026-03-01T00:00:00Z" }] })} actions={null} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Exfiltrates files");
    expect(html).toContain("This agent was revoked");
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
    expect(html).toMatch(/danger[^>]*>[^<]*<span[^>]*>Bash/);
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

describe("Installed tab", () => {
  const tab = (items: InstalledView[], write = true) => renderToStaticMarkup(<InstalledTab items={items} etag="e" write={write} onNotice={noop} onReload={noop} />);
  test("empty state", () => expect(tab([])).toContain("Nothing hired from a market yet"));
  test("update, edited and disabled states with write actions", () => {
    const html = tab([view({ update: true, edited: true, disabled: true })]);
    for (const s of ["Update to v1.2.0", "Edited", "Disabled", "Update", "Fire"]) expect(html).toContain(s);
  });
  test("revoked shows the reason prominently and offers Fire", () => {
    const html = tab([view({ revoked: { reason: "Malware found", at: "2026-03-01T00:00:00Z" }, disabled: true })]);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Malware found");
    expect(html).toContain("Revoked");
    expect(html).toContain("Fire");
  });
  test("read-only hides every write button", () => {
    const html = tab([view({ update: true })], false);
    expect(html).not.toContain("<button");
    expect(html).toContain("Update to v1.2.0");
  });
});

describe("Markets tab", () => {
  const m: MarketView = { name: "Acme Market", url: "https://m.example", host: "m.example", keyId: "k1", fingerprint: "AB12 CD34", addedAt: "2026-01-01T00:00:00Z", fetchedAt: null, agents: 7 };
  test("lists the fingerprint; writes only when allowed", () => {
    const rw = renderToStaticMarkup(<MarketsTab markets={[m]} etag="e" write onNotice={noop} onReload={noop} />);
    expect(rw).toContain("AB12 CD34");
    expect(rw).toContain("Add market");
    expect(rw).toContain("Remove");
    const ro = renderToStaticMarkup(<MarketsTab markets={[m]} etag="e" write={false} onNotice={noop} onReload={noop} />);
    expect(ro).not.toContain("Add market");
    expect(ro).not.toContain("Remove");
  });
  test("no markets yet", () => expect(renderToStaticMarkup(<MarketsTab markets={[]} etag="e" write onNotice={noop} onReload={noop} />)).toContain("No market yet"));
  test("the add dialog shows name, fingerprint and explains trust", () => {
    const html = renderToStaticMarkup(<CandidateBody candidate={{ name: "Acme Market", url: "https://m.example", keyId: "k1", fingerprint: "AB12 CD34", minClientVersion: "1.0.0" }} />);
    expect(html).toContain("Acme Market");
    expect(html).toContain("AB12 CD34");
    expect(html).toContain("pins this key");
  });
});

describe("Route and nav", () => {
  test("Market sits under Work with its own nav entry and crumb", () => {
    const work = NAV_GROUPS.find((g) => g.id === "work")!;
    expect(work.items.some((i) => i.path === "/market" && i.label === "Market")).toBe(true);
    expect(activeNav("/market")).toBe("/market");
    expect(crumbs("/market")).toEqual([{ label: "Market" }]);
  });
  test("#/market renders the Market page, not the not-found note", () => {
    const ctx = { since: "", range: "7d", dataVersion: 0, tiers: [], roles: [] } as unknown as Parameters<typeof renderPage>[1];
    const el = renderPage({ path: "/market", params: new URLSearchParams() }, ctx) as { type: { name: string } };
    expect(el.type.name).toBe("MarketPage");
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
