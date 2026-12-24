import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import type { AgentDetail } from "../src/server/agents.types.ts";
import { AgentHero } from "../src/web/components/agent.hero.tsx";
import { JobPanel } from "../src/web/components/agent.job.panel.tsx";
import { AboutPanel, AgentDetailTabs } from "../src/web/components/agent.overview.panels.tsx";
import { FilesPanel, ModelPanel, OwnerPanel, ToolsPanel, UsagePanel } from "../src/web/components/agent.panels.tsx";
import { PromptPanel } from "../src/web/components/agent.prompt.panel.tsx";
import { DangerPanel, SourcePanel } from "../src/web/components/agent.source.panel.tsx";
import type { AgentOps } from "../src/web/components/agent.ops.tsx";

const coder = PRESET_ROLES.find((r) => r.name === "coder")!;
const detail: AgentDetail = {
  default_changed: false, name: "coder", kind: "preset", source: null, status: "enabled", description: coder.description, color: "green",
  tier: "work", pin: null, alias: "sonnet", model_id: "claude-sonnet-5-5", tools: ["Read", "Grep", "Bash"], disallowed_tools: null,
  scopes: [{ scope: "user", path: "/tmp/coder.md", state: "edited" }], main_agent: false,
  usage: { requests: 2, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: 1 },
  prompt: "## Role\nBuild.\n\n## Working rules\n- be brief", prompt_source: "default",
  file_path: null, warnings: [], etag: "e1", customized: [], effort: null, defaults: null,
};
const html = (n: React.ReactElement) => renderToStaticMarkup(n);
const ops = {} as AgentOps; // only called on click

const page = () => [
  <AgentHero agent={detail} />, <AgentDetailTabs name="coder" tab="overview" hide={[]} />, <AboutPanel agent={detail} />,
  <JobPanel name="coder" kind="preset" />, <ToolsPanel agent={detail} />, <ModelPanel agent={detail} />, <FilesPanel agent={detail} />,
  <OwnerPanel agent={detail} write />, <UsagePanel agent={detail} />, <PromptPanel agent={detail} />,
  <SourcePanel agent={detail} market={new Map()} />, <DangerPanel agent={detail} write ops={ops} />,
].map(html).join("\n");

describe("agent detail page in Indonesian", () => {
  beforeAll(() => setCurrentLang("id"));
  afterAll(() => setCurrentLang("en"));

  test("every panel speaks Indonesian", () => {
    const out = page();
    for (const word of [
      "Tentang", "sang Pembangun", "Watak: fokus, rapi", "Kapan manager memilihnya", "Beri saya…", "Jangan beri saya…", "Pertanyaan desain", "Jadwalkan tugas",
      "Bisa membaca file dan menjalankan perintah, tidak bisa mengubah file.", "Jalankan", "risiko tinggi", "Model &amp; tingkat usaha", "diubah", "Salin lokasi file user",
      "Agent ini milik siapa", "Aktif", "Pemakaian, 30 hari terakhir", "Prompt sistem", "Dipakai semua pembantu", "Sumber", "Zona berbahaya", "Matikan",
    ]) expect(out).toContain(word);
  });

  test("no English label is left, and names and prompt text stay as written", () => {
    const out = page();
    for (const word of ["About", "When managers pick it", "Hand me", "Schedule a job", "System prompt", "Danger zone", "Whose agent", "Ships with", "Effort", "Requests", "can&#x27;t edit files", "Shared by all helpers"]) {
      expect(out).not.toContain(word);
    }
    expect(out).toContain("Cody");
    expect(out).toContain("Build.");
  });
});
