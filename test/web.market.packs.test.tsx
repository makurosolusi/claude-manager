import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { PackCard, PackDetailView, PackHirePlanView } from "../src/server/market.types.ts";
import { DeleteForm } from "../src/web/components/division.delete.tsx";
import { DivisionHeader } from "../src/web/components/division.header.tsx";
import { PackBody } from "../src/web/components/market.pack.detail.tsx";
import { PackHiredNotice } from "../src/web/components/market.pack.hire.dialog.tsx";
import { PlanBody } from "../src/web/components/market.pack.plan.tsx";
import { PackGrid } from "../src/web/components/market.packs.tab.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { hirePack, packIdOfRef, previewPackHire, removePackDivision, removeText, suggestedDivisionId } from "../src/web/lib/market.packs.ts";
import { MARKET_TABS } from "../src/web/lib/market.view.ts";

const noop = () => {};
const card: PackCard = {
  id: "acme/security-team", author: { handle: "acme", verified: true }, name: "Security Team", purpose: "Finds and fixes holes", category: "security", tags: [],
  latestVersion: "1.2.0", members: 3, tools: ["Read", "Bash"], downloads: 9, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", installed: null,
};
const plan: PackHirePlanView = {
  market: { name: "Acme Market", url: "https://m.example" },
  pack: { id: "acme/security-team", version: "1.2.0", name: "Security Team", purpose: "p", rules: "Never touch prod.\nAsk first." },
  divisionId: "security-team",
  members: [
    { id: "acme/auditor", pinned: "1.2.0", version: "1.2.0", action: "hire", name: "auditor-2", note: null, tier: "work", description: "Audits", tools: [{ name: "Bash", risk: "high" }], dropped: ["hooks"], droppedTools: ["Weird"] },
    { id: "acme/scanner", pinned: "1.0.0", version: "0.9.0", action: "reuse", name: "scanner", note: "reuse v0.9.0 (pack pins v1.0.0)", tier: "work", description: "", tools: null, dropped: [], droppedTools: [] },
  ],
};
const division = (over: Partial<DivisionView> = {}): DivisionView => ({
  id: "security-team", name: "Security Team", purpose: "", manager: "manager", agent: "security-team-manager", implicit: false, roster: [], rules: "", scope: "", labels: {},
  template: null, icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null, ...over,
});

describe("Divisions tab", () => {
  test("is a Market tab", () => expect(MARKET_TABS.map((t) => t.id)).toContain("divisions"));
  test("cards show name, author, purpose, member count, tool risk and a link to the detail", () => {
    const html = renderToStaticMarkup(<PackGrid items={[card, { ...card, id: "acme/b", name: "B", installed: { divisionId: "b", version: "1.0.0" } }]} q="" market="Acme Market" onHire={noop} />);
    expect(html).toContain("Security Team");
    expect(html).toContain("acme");
    expect(html).toContain("Finds and fixes holes");
    expect(html).toContain("3 agents");
    expect(html).toContain("Can use Bash");
    expect(html).toContain("pack=acme%2Fsecurity-team");
    expect(html).toContain("Hired v1.0.0");
    expect(html).toContain('aria-label="Hire Security Team"');
  });
  test("read-only has no Hire button; empty states differ for a search", () => {
    expect(renderToStaticMarkup(<PackGrid items={[card]} q="" market="m" />)).not.toContain("<button");
    expect(renderToStaticMarkup(<PackGrid items={[]} q="" market="m" />)).toContain("lists no divisions yet");
    expect(renderToStaticMarkup(<PackGrid items={[]} q="zzz" market="m" />)).toContain("No divisions match");
  });
});

describe("Pack detail and plan", () => {
  test("detail shows the full rules and every member with installed marks", () => {
    const member = (id: string, title: string, installed: PackDetailView["members"][number]["installed"]) => ({
      id, version: "1.0.0", title, author: "acme", icon: { kind: "curated", name: "bug" } as never, tools: ["Bash"], rating: { average: null, count: 0 }, status: "ok" as const, installed, localName: title.toLowerCase(),
    });
    const data: PackDetailView = {
      market: { name: "m", url: "https://m.example" }, pack: { ...card, rules: "Rule one\nRule two", versions: [] },
      members: [member("acme/auditor", "Auditor", null), member("acme/scanner", "Scanner", { name: "scanner", version: "0.9.0", update: false })], divisions: [],
    };
    const html = renderToStaticMarkup(<PackBody data={data} market="m" write onHire={noop} />);
    expect(html).toContain("Rule one\nRule two");
    expect(html).toContain("Auditor");
    expect(html).toContain("Will be hired as auditor");
    expect(html).toContain("Installed as scanner v0.9.0: will be reused");
    expect(html).toContain("Hire division");
  });
  test("plan shows hire vs reuse with the pin note, renames, dropped items and the rules", () => {
    const html = renderToStaticMarkup(<PlanBody plan={plan} divisionId="security-team" onDivisionId={noop} disabled={false} />);
    expect(html).toContain("auditor-2");
    expect(html).toContain("reuse v0.9.0 (pack pins v1.0.0)");
    expect(html).toContain("Reuse");
    expect(html).toContain("hooks");
    expect(html).toContain("Weird");
    expect(html).toContain("Never touch prod.\nAsk first.");
    expect(html).toContain('value="security-team"');
    expect(html).toContain("All tools");
  });
  test("success toast links to the new division", () => {
    const html = renderToStaticMarkup(<PackHiredNotice hired={{ divisionId: "security-team", name: "Security Team", hired: 1, reused: 1, warning: null }} onClose={noop} />);
    expect(html).toContain("#/divisions/security-team");
  });
});

describe("Hire flow requests", () => {
  const calls: { path: string; ifMatch: string | null; body: Record<string, unknown> | null }[] = [];
  const realFetch = globalThis.fetch;
  const stub = (respond: (body: Record<string, unknown> | null) => Response) => {
    calls.length = 0;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "t" });
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ path: url, ifMatch: new Headers(init?.headers).get("If-Match"), body });
      return respond(body);
    }) as typeof fetch;
  };
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

  test("dry run first, then the real hire with If-Match and the previewed version", async () => {
    stub((b) => (b?.dryRun ? Response.json({ preview: plan }) : Response.json({ divisionId: "security-team", hired: ["auditor-2"], reused: ["scanner"], warning: null, applied: 1, etag: "e2" }, { status: 201 })));
    const p = await previewPackHire("Acme Market", "acme/security-team", "", "e1");
    const r = await hirePack("Acme Market", "acme/security-team", p.pack.version, "security-team", "e1");
    expect(r.divisionId).toBe("security-team");
    expect(calls.map((c) => c.path)).toEqual(["/api/market/hire-division", "/api/market/hire-division"]);
    expect(calls[0]!.body).toMatchObject({ dryRun: true, id: "acme/security-team", market: "Acme Market" });
    expect(calls[1]!.body).toMatchObject({ version: "1.2.0", divisionId: "security-team" });
    expect(calls[1]!.body?.dryRun).toBeUndefined();
    expect(calls[1]!.ifMatch).toBe("e1");
  });
  test("a 409 yields the suggested free id", async () => {
    stub(() => Response.json({ error: 'division "x" already exists; try "x-2"' }, { status: 409 }));
    const err = await hirePack("m", "a/b", "1.0.0", "x", "e").catch((e: unknown) => e);
    expect(suggestedDivisionId(err)).toBe("x-2");
    expect(suggestedDivisionId(new Error("boom"))).toBeNull();
  });
  test("remove-division sends fireHired with If-Match; the result text lists fired and kept", async () => {
    stub(() => Response.json({ divisionId: "d", fired: ["a"], kept: [{ name: "b", why: "used by frontend" }], applied: 1, etag: "e3" }));
    const r = await removePackDivision("d", true, "e2");
    expect(calls[0]!.body).toEqual({ divisionId: "d", fireHired: true });
    expect(calls[0]!.ifMatch).toBe("e2");
    expect(removeText("D", r)).toBe("D deleted. Fired a. Kept b (used by frontend).");
  });
  test("pack id comes from the ref after the host", () => expect(packIdOfRef("m.example/acme/security-team")).toBe("acme/security-team"));
});

describe("Division from a pack", () => {
  const header = (d: DivisionView) => renderToStaticMarkup(<DivisionHeader division={d} running={0} tab="overview" tabHref={() => "#"} write busy={false} onDuplicate={noop} onDelete={noop} />);
  test("the header chip names the pack and its version and links to the market detail", () => {
    const html = header(division({ pack: { ref: "m.example/acme/security-team", version: "1.2.0" } }));
    expect(html).toContain("From pack acme/security-team v1.2.0");
    expect(html).toContain("pack=acme%2Fsecurity-team");
    expect(header(division())).not.toContain("From pack");
  });
  test("the fire-agents checkbox exists only for pack divisions", () => {
    const form = (fromPack: boolean) => renderToStaticMarkup(<DeleteForm name="Security Team" fromPack={fromPack} busy={false} onCancel={noop} onConfirm={noop} />);
    expect(form(true)).toContain("Also fire agents this division hired");
    expect(form(true)).toContain("are kept");
    expect(form(false)).not.toContain("Also fire agents");
  });
});
