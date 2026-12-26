import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { AgentsBulkBar } from "../src/web/components/agents.bulk.bar.tsx";
import { AgentsCompare } from "../src/web/components/agents.compare.tsx";
import { AgentsHierarchy } from "../src/web/components/agents.hierarchy.tsx";
import { AgentsInsight } from "../src/web/components/agents.insight.tsx";
import { AgentsList, useAgentsView } from "../src/web/components/agents.list.tsx";
import { AgentsAddMenu, AgentsTabs } from "../src/web/components/agents.tabs.tsx";
import { rosterText } from "../src/web/components/agent.ops.tsx";
import { installLabel } from "../src/web/components/division.choice.tsx";
import { costNote } from "../src/web/components/cost.cell.tsx";
import { appliedText, readOnlyReason } from "../src/web/lib/agent.write.ts";
import { exportNotice } from "../src/web/lib/agentfile.client.ts";
import { AGENT_TABS } from "../src/web/lib/agents.owner.ts";
import { rerouteColumnNote, rerouteHint } from "../src/web/lib/reroute.ts";
import { AgentsTeamHeader, TeamEmpty } from "../src/web/components/agents.team.header.tsx";
import { DETAIL_TABS, sourceBadge } from "../src/web/lib/agents.facets.ts";
import { affectedBy } from "../src/web/lib/agents.hierarchy.ts";
import { builtinInsight } from "../src/web/lib/agents.insight.ts";
import { liveLine } from "../src/web/lib/agents.live.ts";
import { levelLabel, toolsLabel } from "../src/web/lib/agents.table.ts";
import { NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { AgentsPage } from "../src/web/pages/agents.page.tsx";
import { builtin, installed, mk, preset } from "./web.agents.fixture.ts";

beforeAll(() => setCurrentLang("id"));
afterAll(() => setCurrentLang("en"));

const noop = () => {};
const manager = mk({ name: "manager", kind: "preset", tier: "think", scopes: installed });

function List({ layout }: { layout: "cards" | "table" }) {
  const params = new URLSearchParams(`layout=${layout}`);
  const view = useAgentsView(params, "team");
  return (
    <AgentsList tab="team" params={params} view={view} rows={[manager, preset]} data={undefined} ctx={{ market: new Map(), divisions: [] }}
      divisions={[{ id: "default", name: "Default" }]} empty={null} summary={null} card={() => null} menu={() => null} loading={false} onRetry={noop} />
  );
}

describe("the frame of the Agents page in Indonesian", () => {
  test("no English original is left in what it draws", () => {
    const html = [
      <AgentsPage since=""range="30d" dataVersion={0} params={new URLSearchParams()} tiers={undefined} roles={[]} />,
      <AgentsTabs tab="team" params={new URLSearchParams()} />,
      <AgentsAddMenu write hireHref="#/agents" />,
      <AgentsTeamHeader rows={[manager, preset]} />,
      <TeamEmpty />,
      <List layout="cards" />,
      <List layout="table" />,
      <AgentsBulkBar rows={[preset]} shown={[preset, manager]} ops={{} as never} onSelect={noop} />,
      <AgentsCompare names={["nobody"]} items={[]} write usesOf={() => ({ rows: [] })} onRemove={noop} onClear={noop} />,
      <AgentsInsight insight={{ text: "x", preferCoder: true }} write onNotice={noop} />,
      <AgentsHierarchy items={[preset]} tiers={undefined} write onEdit={noop} />,
    ].map((node) => renderToStaticMarkup(node)).join("\n");
    for (const english of [
      "Agent sections", "Add agent", "Install agent file", "Browse market", "Hire from a plugin", "Loading…", "Agents on a team",
      "Your team", "Your manager", "Not installed", "No agents yet", "Copy install command", "in 30 days",
      "Search name", "Search agents", "Recently used", ">Sort", "Layout", "Source", ">Division<","Has update", "No tier", "Main agent", "Actions",
      "Selected agents", "selected<", "Select all", "Add to division", "Disable…", "Remove…", "Clear selection",
      "Clear compare", "No agent with this name", "from compare", "Prefer coder for coding work",
      "Who runs on which model", "You (owner)", "No main agent", "Loading tier models",
    ]) expect(html.match(new RegExp(`.{0,80}${english.replace(/[()]/g, "\\$&")}.{0,40}`))?.[0]).toBeUndefined();
    for (const indonesian of ["My team", "Available", "Tim Anda", "Cari nama", "agent dipilih", "Bandingkan", "Siapa memakai model apa"]) expect(html).toContain(indonesian);
  });

  test("the words the helpers build follow the language", () => {
    expect(NAV_GROUPS[1]!.items[0]!.tabs!.map((t) => t.label)).toEqual(["Managers", "Live sessions", "Work overview", "Agents", "Divisions", "Tools"]);
    expect(NAV_GROUPS[1]!.items[0]!.action!.label).toBe("Hire");
    expect(AGENT_TABS[2].about).toStartWith("Biaya");
    expect(DETAIL_TABS[0].label).toBe("Overview");
    expect(sourceBadge(builtin)).toBe("Bawaan");
    expect(levelLabel("main")).toBe("Agent utama");
    expect(toolsLabel({ name: "a", source: "file", tools: null, disallowed_tools: null })).toBe("Semua tool");
    expect(liveLine("manager", { presence: "idle", manager: "manager", managerId: "1", project: "p/q" })).toBe("Menganggur di p/q");
    expect(affectedBy("basic", []).at(-1)!.label).toStartWith("Semua sesi");
    expect(builtinInsight([builtin])!.text).toContain("dalam 30 hari");
  });

  test("shared reasons, the hire button and the page's own notices follow the language", () => {
    expect(readOnlyReason()).toStartWith("Dijalankan dengan --read-only");
    expect(rerouteHint()).toContain("Jalankan `claude-manager doctor`");
    expect(rerouteColumnNote()).toStartWith("Porsi permintaan");
    expect([installLabel([]), installLabel(["default"])]).toEqual(["Pasang", "Pasang dan tambahkan ke tim"]);
    expect(costNote()).toStartWith("Biaya · ");
    expect(appliedText("Prompt Anda dipertahankan untuk", "coder", 2)).toBe("Prompt Anda dipertahankan untuk coder · diterapkan ke 2 pemasangan.");
    expect(rosterText([{ id: "web", assign: ["coder"], unassign: [] }], [{ id: "web", name: "Web" }])).toBe("coder ditambahkan ke Web.");
    expect(exportNotice("shot", { where: { downloaded: true } }, noop)!.text).toBe("shot.agent di-download ke folder Downloads browser Anda.");
  });
});
