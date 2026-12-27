import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import type { AgentDetail } from "../src/server/agents.types.ts";
import { DefaultBanner } from "../src/web/components/agent.default.banner.tsx";
import { AgentHero } from "../src/web/components/agent.hero.tsx";
import { JobPanel } from "../src/web/components/agent.job.panel.tsx";
import { PromptPanel } from "../src/web/components/agent.prompt.panel.tsx";
import { ToolsPanel } from "../src/web/components/agent.panels.tsx";
import { fromDetail, isDirty, toPatch } from "../src/web/lib/agent.form.ts";
import { groupTools, outlineOf, splitShared, toolsSentence, tokenEstimate, wordCount } from "../src/web/lib/agent.prompt.ts";
import { EditorFixture } from "./web.agent.detail.fixture.tsx";

const coder = PRESET_ROLES.find((r) => r.name === "coder")!;
const detail = (o: Partial<AgentDetail> = {}): AgentDetail => ({
  default_changed: false, name: "coder", kind: "preset", source: null, status: "enabled", description: coder.description, color: "green",
  tier: "work", pin: null, alias: "sonnet", model_id: "claude-sonnet-5-5", tools: ["Read", "Grep", "Bash"], disallowed_tools: null,
  scopes: [], main_agent: false, usage: { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null },
  prompt: "Intro text.\n\n## Role\nBuild.\n\n## Checks\nTest.\n\n## Working rules\n- be brief\n\n## Report\nSTATUS: DONE", prompt_source: "default",
  file_path: null, warnings: [], etag: "e1", customized: [], effort: "high",
  defaults: { description: coder.description, tools: coder.tools!, disallowed_tools: null, color: "green", effort: "high", prompt: "New default.", tier: "work" }, ...o,
});
const html = (n: React.ReactElement) => renderToStaticMarkup(n);

describe("agent hero", () => {
  test("h1 carries the nickname and the role", () => {
    const out = html(<AgentHero agent={detail()} />);
    expect(out).toMatch(/<h1[^>]*aria-label="Cody, coder"[^>]*>.*Cody.*coder/s);
    expect(out).not.toContain("Effort: high"); // model and effort live on their own tab now
    expect(out).toContain('title="Off"'); // one status instead (the fixture has no installed file)
    expect(out).toContain(">Preset<");
    expect(out).toContain('data-avatar');
  });
  test("a custom agent's h1 is just its name", () => {
    const out = html(<AgentHero agent={detail({ name: "my-bot", kind: "custom" })} />);
    expect(out).toMatch(/<h1[^>]*aria-label="my-bot"/);
    expect(out).not.toContain("Character:");
    expect(out).not.toContain("Hired from");
  });
  test("a market-hired agent shows source, version and the short sha256", () => {
    const sha = "0123456789abcdef".repeat(4); // test-only
    const hired_from = { source: "market" as const, ref: "m.example/acme/auditor", version: "1.2.0", sha256: sha, hired_at: "2026-12-01T00:00:00Z" };
    const out = html(<AgentHero agent={detail({ name: "auditor", kind: "custom", hired_from })} />);
    expect(out).toContain("Hired from m.example/acme/auditor · v1.2.0 · sha256 0123456789ab");
    expect(out).not.toContain(sha);
  });
});

describe("job panel", () => {
  test("lists three items and links the right teammate", () => {
    const out = html(<JobPanel name="coder" kind="preset" />);
    expect(out.match(/<li /g)?.length).toBe(3);
    // The headings judge; the list items keep their own ticks.
    expect(out).toContain("lucide-thumbs-up");
    expect(out).toContain("lucide-thumbs-down");
    expect(out).toContain("lucide-check");
    expect(out).toContain("Don&#x27;t hand me…");
    expect(out).toContain('href="#/agents/architect"');
    expect(out).toContain("Archie");
  });
  test("custom agents have no job panel", () => {
    expect(html(<JobPanel name="my-bot" kind="custom" />)).toBe("");
  });
});

describe("newer default banner", () => {
  const props = { write: true, onNotice: () => {}, onReload: () => {} };
  test("shows only when default_changed, with the three actions", () => {
    expect(html(<DefaultBanner agent={detail()} {...props} />)).toBe("");
    const out = html(<DefaultBanner agent={detail({ default_changed: true })} {...props} />);
    expect(out).toContain("A newer default prompt is available");
    for (const label of ["Compare", "Use new default", "Keep mine"]) expect(out).toContain(label);
  });
  test("read-only keeps Compare only", () => {
    const out = html(<DefaultBanner agent={detail({ default_changed: true })} {...props} write={false} />);
    expect(out).toContain("Compare");
    expect(out).not.toContain("Keep mine");
  });
});

describe("prompt panel", () => {
  test("outline lists the ## headings and the shared block is collapsed", () => {
    const out = html(<PromptPanel agent={detail()} />);
    expect(out).toContain('aria-label="Prompt sections"');
    expect(out).toContain(">Role<");
    expect(out).toContain(">Checks<");
    expect(out).not.toMatch(/<nav[^>]*>.*Working rules.*<\/nav>/s);
    expect(out).toMatch(/<details(?![^>]*\sopen)[^>]*>.*Shared by all helpers/s);
    expect(out).toContain("words · about");
  });
  test("an agent without a prompt says so", () => {
    expect(html(<PromptPanel agent={detail({ prompt: null })} />)).toContain("No prompt available.");
  });
  test("source badge reads Edited by you only for a preset whose prompt differs from the default", () => {
    expect(html(<PromptPanel agent={detail({ kind: "preset", prompt_source: "config", customized: ["prompt"] })} />)).toContain("Edited by you");
    expect(html(<PromptPanel agent={detail({ kind: "preset", prompt_source: "config", customized: [] })} />)).not.toContain("Edited by you");
    expect(html(<PromptPanel agent={detail({ kind: "custom", prompt_source: "config", customized: [] })} />)).not.toContain("Edited by you");
  });
});

describe("prompt helpers", () => {
  test("splitShared cuts at the working rules heading", () => {
    const { own, shared } = splitShared(detail().prompt!);
    expect(own.endsWith("Test.")).toBe(true);
    expect(shared.startsWith("## Working rules")).toBe(true);
    expect(splitShared("no rules here")).toEqual({ own: "no rules here", shared: "" });
  });
  test("outline ids stay unique for repeated headings", () => {
    const ids = outlineOf("## A\n## A\n## B").map((o) => o.id);
    expect(new Set(ids).size).toBe(3);
  });
  test("token estimate is words × 1.3", () => {
    expect(wordCount("a b  c\nd")).toBe(4);
    expect(tokenEstimate("a b c d e f g h i j")).toBe(13);
  });
  test("tools group in plain words", () => {
    expect(groupTools(["Bash", "Read", "mcp__x"]).map((g) => g.group)).toEqual(["Read", "Run", "Other"]);
    expect(toolsSentence(["Read", "Bash"])).toBe("Can read files and run commands, can't edit files.");
    expect(toolsSentence(["Read", "Edit"])).toBe("Can read files and edit files.");
    expect(html(<ToolsPanel agent={detail()} />)).toContain("Can read files and run commands, can&#x27;t edit files.");
  });
});

describe("editor effort and hints", () => {
  test("effort control sits in the editor with the default selected", () => {
    const out = html(<EditorFixture agent={detail()} />);
    expect(out).toContain("Effort");
    expect(out).toMatch(/<option value="high" selected/);
    expect(out).not.toContain("Session default");
    expect(out).toContain("when not to (who instead)");
    expect(out).toContain("300–900 words works best for helpers");
  });
  test("a custom agent without effort offers the session default", () => {
    expect(html(<EditorFixture agent={detail({ name: "my-bot", kind: "custom", effort: null, defaults: null })} />)).toContain("Session default");
  });
  test("effort edits become a PATCH value; clearing resets it", () => {
    const a = fromDetail(detail());
    const b = { ...a, effort: "max" };
    expect(isDirty(a, b)).toBe(true);
    expect(toPatch(a, b, "preset")).toEqual({ effort: "max" });
    expect(toPatch(a, { ...a, effort: "" }, "custom")).toEqual({ reset: ["effort"] });
  });
});
