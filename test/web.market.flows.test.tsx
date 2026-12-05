import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { InstalledView, LocalMarketResponse, MarketCandidateView, MarketView } from "../src/server/market.types.ts";
import { AddMarketDialog, CandidateBody } from "../src/web/components/market.add.dialog.tsx";
import { DivisionChoice, divisionsBody, installLabel, pickableDivisions } from "../src/web/components/division.choice.tsx";
import { InstalledTab, installedMenu } from "../src/web/components/market.installed.tab.tsx";
import { MarketsTab } from "../src/web/components/market.markets.tab.tsx";
import { HiredToast } from "../src/web/components/market.toast.tsx";
import { MarketWelcome } from "../src/web/components/market.welcome.tsx";
import { agentCountText, categoriesOf, detailTabOf, installedStatuses, MARKET_SORTS, marketUrlError, toolText } from "../src/web/lib/market.view.ts";

const noop = () => {};
const candidate: MarketCandidateView = { name: "Agent Market", url: "http://localhost:3000", keyId: "k1", fingerprint: "AB12 CD34", minClientVersion: "3.0.0", agents: 12, agentsMore: false };
const market: MarketView = { name: "Acme Market", url: "https://m.example", host: "m.example", keyId: "k1", fingerprint: "AB12 CD34", addedAt: "2026-01-01T00:00:00Z", fetchedAt: null, agents: 7, token: { set: false, last4: null, handle: null } };
const view = (over: Partial<InstalledView> = {}): InstalledView => ({
  name: "auditor", id: "acme/auditor", market: { name: "Acme Market", url: "https://m.example" }, version: "1.0.0", latest: "1.2.0", update: false, revoked: null, edited: false, disabled: false, ...over,
});
const division = (over: Partial<DivisionView>): DivisionView => ({
  id: "x", name: "X", purpose: "", manager: "manager", agent: "x-manager", implicit: false, roster: [], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null, ...over,
});

describe("First run", () => {
  const welcome = (local: LocalMarketResponse | null, write = true) => renderToStaticMarkup(<MarketWelcome local={local} write={write} etag="e" onNotice={noop} onReload={noop} />);
  test("explains markets and safety, with Add a market as the primary action", () => {
    const html = welcome({ url: "http://localhost:3000", candidate: null, added: false });
    expect(html).toContain("A market is a catalogue of agents");
    expect(html).toContain("signature-checked");
    expect(html).toContain("Add a market");
    expect(html).not.toContain("Connect to local market");
  });
  test("a market detected on this machine gets a one-click connect that opens the trust step with its fingerprint", () => {
    const html = welcome({ url: "http://localhost:3000", candidate, added: false });
    expect(html).toContain("found on this machine");
    expect(html).toContain("Connect to local market (localhost:3000)");
    expect(html).toContain("12 agents");
    const dialog = renderToStaticMarkup(<AddMarketDialog open candidate={candidate} etag="e" onClose={noop} onNotice={noop} onReload={noop} />);
    expect(dialog).toContain("Trust this market?");
    expect(dialog).toContain("AB12 CD34");
    expect(dialog).toContain("Trust &amp; add");
  });
  test("an already added local market is not offered again; read-only shows the command instead of buttons", () => {
    expect(welcome({ url: "http://localhost:3000", candidate, added: true })).not.toContain("Connect to local market");
    const ro = welcome({ url: "http://localhost:3000", candidate, added: false }, false);
    expect(ro).not.toContain("<button");
    expect(ro).toContain("claude-manager market add");
  });
});

describe("Add market dialog", () => {
  test("address validation mirrors the server: https, or http only on this machine", () => {
    expect(marketUrlError("")).toContain("Enter the market");
    expect(marketUrlError("market.example.com")).toContain("full address");
    expect(marketUrlError("http://market.example.com")).toContain("https://");
    expect(marketUrlError("https://u:p@market.example.com")).toContain("user name");
    expect(marketUrlError("https://market.example.com")).toBeNull();
    expect(marketUrlError(" http://localhost:3000 ")).toBeNull();
    expect(marketUrlError("http://127.0.0.1:3000")).toBeNull();
  });
  test("the address step asks for a URL; the preview names the market, its size and explains the pinned key", () => {
    const step1 = renderToStaticMarkup(<AddMarketDialog open etag="e" onClose={noop} onNotice={noop} onReload={noop} />);
    expect(step1).toContain('id="market-url"');
    expect(step1).toContain("Check market");
    const card = renderToStaticMarkup(<CandidateBody candidate={{ ...candidate, agents: 50, agentsMore: true }} />);
    expect(card).toContain("Agent Market");
    expect(card).toContain("50+ agents");
    expect(card).toContain("AB12 CD34");
    expect(card).toContain("warned if this key ever changes");
    expect(renderToStaticMarkup(<CandidateBody candidate={{ ...candidate, agents: null }} />)).not.toContain("agents</p>");
  });
  test("agent count text", () => {
    expect(agentCountText(1, false)).toBe("1 agent");
    expect(agentCountText(0, false)).toBe("0 agents");
    expect(agentCountText(null, false)).toBeNull();
  });
});

describe("Browse helpers", () => {
  test("sorts are Popular, Recently updated, Top rated; categories come from the cards plus the selected one", () => {
    expect(MARKET_SORTS.map((s) => s.label)).toEqual(["Popular", "Recently updated", "Top rated"]);
    expect(categoriesOf([{ category: "review" }, { category: "docs" }, { category: "review" }], "security")).toEqual(["docs", "review", "security"]);
    expect(categoriesOf([], "")).toEqual([]);
  });
  test("detail tab from the URL falls back to Overview; tools are explained", () => {
    expect(detailTabOf("reviews")).toBe("reviews");
    expect(detailTabOf("nope")).toBe("overview");
    expect(detailTabOf(null)).toBe("overview");
    expect(toolText("mcp__github__create_issue")).toContain('"github"');
    expect(toolText("Frobnicate")).toContain("Claude Code tool");
  });
});

describe("Hire with divisions", () => {
  test("Add to team offers Default first with nothing ticked; each division is a checkbox", () => {
    const list = pickableDivisions([division({ id: "sec", name: "Security", purpose: "Red team" }), division({ id: "default", name: "Default", implicit: true }), division({ id: "web", name: "Web" })]);
    expect(list.map((d) => d.id)).toEqual(["default", "sec", "web"]);
    const fresh = renderToStaticMarkup(<DivisionChoice divisions={list} picked={[]} onChange={noop} />);
    expect(fresh).toContain("Add to team");
    expect(fresh.match(/type="checkbox"/g)).toHaveLength(3);
    expect(fresh).not.toContain('checked=""');
    const html = renderToStaticMarkup(<DivisionChoice divisions={list} picked={["sec"]} onChange={noop} />);
    expect(html).toMatch(/checked=""[^>]*\/><span[^>]*><span[^>]*>Security/);
    expect(html).toContain("Red team");
    expect(renderToStaticMarkup(<DivisionChoice divisions={[]} picked={[]} onChange={noop} />)).toContain("No teams yet");
    expect(renderToStaticMarkup(<DivisionChoice divisions={new Error("offline")} picked={[]} onChange={noop} />)).toContain("offline");
  });
  test("the request carries the ticked teams as divisions; the button says Install, or Install and add to team", () => {
    expect(divisionsBody([])).toEqual({});
    expect(divisionsBody(["default", "sec"])).toEqual({ divisions: ["default", "sec"] });
    expect([installLabel([]), installLabel(["default"])]).toEqual(["Install", "Install and add to team"]);
  });
  test("success toast links to the agent and to divisions, and names the divisions it joined", () => {
    const html = renderToStaticMarkup(<HiredToast hired={{ name: "auditor", market: "Acme Market", divisions: ["Security"] }} onClose={noop} />);
    expect(html).toContain("Hired auditor from Acme Market");
    expect(html).toContain("Added to Security");
    expect(html).toContain('href="#/agents/auditor"');
    expect(html).toContain('href="#/divisions"');
    expect(renderToStaticMarkup(<HiredToast hired={null} onClose={noop} />)).toBe("");
  });
});

describe("Installed tab", () => {
  const tab = (items: InstalledView[], write = true) => renderToStaticMarkup(<InstalledTab items={items} markets={[market]} etag="e" write={write} onNotice={noop} onReload={noop} />);
  test("empty state links to Browse", () => {
    expect(tab([])).toContain("Nothing hired from a market yet");
    expect(tab([])).toContain("Browse agents");
  });
  test("statuses: most urgent first, Up to date only without update or revocation", () => {
    expect(installedStatuses(view()).map((s) => s.label)).toEqual(["Up to date"]);
    expect(installedStatuses(view({ update: true, edited: true })).map((s) => s.label)).toEqual(["Update available", "Edited"]);
    expect(installedStatuses(view({ revoked: { reason: "x", at: "" }, disabled: true })).map((s) => s.label)).toEqual(["Revoked", "Disabled"]);
  });
  test("rows show status, last check, Check for updates and the actions menu; revoked reason is a prominent alert", () => {
    const html = tab([view({ update: true, edited: true, disabled: true }), view({ name: "leaker", revoked: { reason: "Malware found", at: "2026-03-01T00:00:00Z" }, disabled: true })]);
    for (const s of ["Update to v1.2.0", "Edited", "Disabled", "Revoked", "Check for updates", "More actions for auditor", "checked", "1 revoked"]) expect(html).toContain(s);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Malware found");
  });
  test("menu: Open agent and View in market always; Update and Fire only with writes", () => {
    const act = { update: noop, fire: noop };
    expect(installedMenu(view({ update: true }), true, act).map((i) => i.label)).toEqual(["Open agent", "View in market", "Update to v1.2.0", "Fire"]);
    expect(installedMenu(view({ update: true }), false, act).map((i) => i.label)).toEqual(["Open agent", "View in market"]);
    expect(installedMenu(view({ market: null }), true, act).map((i) => i.id)).toEqual(["open", "fire"]);
    expect(installedMenu(view(), true, act).find((i) => i.id === "fire")?.destructive).toBe(true);
  });
  test("read-only: no Check for updates button", () => {
    expect(tab([view({ update: true })], false)).not.toContain("Check for updates");
  });
});

describe("Markets tab", () => {
  test("lists fingerprint, agent count and last refresh; Refresh and Remove only with writes; Remove asks first", () => {
    const rw = renderToStaticMarkup(<MarketsTab markets={[market]} etag="e" write onNotice={noop} onReload={noop} />);
    for (const s of ["AB12 CD34", "Not refreshed yet", "Refresh", "Remove", "Add a market"]) expect(rw).toContain(s);
    expect(rw).toContain("<dialog");
    expect(rw).toContain("Remove market");
    expect(rw).toContain("no longer get updates or revocation warnings");
    const ro = renderToStaticMarkup(<MarketsTab markets={[market]} etag="e" write={false} onNotice={noop} onReload={noop} />);
    expect(ro).not.toContain("Remove");
    expect(ro).not.toContain("Add a market");
  });
  test("no markets yet", () => expect(renderToStaticMarkup(<MarketsTab markets={[]} etag="e" write onNotice={noop} onReload={noop} />)).toContain("No market yet"));
});
