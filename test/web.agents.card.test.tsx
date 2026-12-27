import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentRow } from "../src/server/agents.types.ts";
import { AgentCard } from "../src/web/components/agent.card.tsx";
import { UpstreamBanner } from "../src/web/components/agent.default.banner.tsx";
import { AgentPeek } from "../src/web/components/agent.peek.tsx";
import { agentTab, hiredAsMap, hiredLabel } from "../src/web/lib/agents.owner.ts";
import { builtin, cardProps, custom, installed, mk, own, plugin, preset } from "./web.agents.fixture.ts";

// The agent card and its peek panel, and how hired copies show on them.

/** Tab of a row when coder, ui-ux and mine are on a team (as in the owner tests). */
const tabOf = (r: AgentRow) => agentTab(r, new Set(["manager", "coder", "ui-ux", "mine"]));

describe("card says things once", () => {
  const idle: AgentRow = { ...preset, status: "enabled", usage: { ...preset.usage, requests: 0, last_ts: null } };

  test("'not used in 30 days' appears once", () => {
    const out = renderToStaticMarkup(<AgentCard {...cardProps(idle)} />);
    expect(out.match(/not used in 30 days/gi)).toHaveLength(1);
  });
  test("the select box waits for hover, focus or touch until something is selected", () => {
    const card = (selecting: boolean) => renderToStaticMarkup(<AgentCard {...cardProps(idle)} selected={false} onSelect={() => {}} selecting={selecting} />);
    expect(card(false)).toContain("opacity-0 group-focus-within:opacity-100 group-hover:opacity-100");
    expect(card(true)).not.toContain("opacity-0 group-focus-within");
  });
});

describe("hired agents in the pool", () => {
  const hired = mk({ name: "acme-lint", kind: "custom", tier: "work", scopes: installed, hired_from: { source: "plugin", ref: "acme:lint", hired_at: "2026-12-01T00:00:00Z" } });
  const hiredFile = mk({ name: "mine-copy", kind: "custom", tier: "work", scopes: installed, hired_from: { source: "file", ref: "/h/.claude/agents/mine.md", hired_at: "2026-12-01T00:00:00Z" } });
  const card = (row: AgentRow, extra: { hiredAs?: string } = {}) => renderToStaticMarkup(<AgentCard {...cardProps(row)} {...extra} />);

  test("a hired copy stays in My team with a Hired from badge; labels follow the source", () => {
    expect(agentTab(hired, new Set(["acme-lint"]))).toBe("team");
    expect(tabOf(hired)).toBe("available");
    expect(hiredLabel(hired)).toBe("Hired from acme");
    expect(hiredLabel(hiredFile)).toBe("Hired from mine");
    expect(hiredLabel(custom)).toBeNull();
    expect(card(hired)).toContain("Plugin acme");
    expect(card(custom)).not.toContain("Plugin acme");
  });
  test("the original shows Hired as, matched by plugin ref or file path", () => {
    const map = hiredAsMap([plugin, own, hired, hiredFile, { ...hired, name: "acme-x", hired_from: { source: "market", ref: "h/a/x", hired_at: "t" } }]);
    expect([...map]).toEqual([["acme:lint", "acme-lint"], ["mine", "mine-copy"]]);
    expect(card(plugin, { hiredAs: "acme-lint" })).toContain("Hired as acme-lint");
  });
  test("upstream changed and source removed get their own badge", () => {
    expect(card({ ...hired, upstream_changed: true })).toContain("Upstream changed");
    const gone = card({ ...hired, upstream_gone: true });
    expect(gone).toContain("Source removed");
    expect(gone).not.toContain("Upstream changed");
    expect(card(hired)).not.toContain("Upstream changed");
  });
  test("the detail banner offers Take upstream and Keep mine, only when writable", () => {
    const banner = (a: Partial<AgentRow>, write: boolean) => renderToStaticMarkup(<UpstreamBanner agent={{ ...hired, etag: "e", ...a }} write={write} onNotice={() => {}} onReload={() => {}} />);
    const changed = banner({ upstream_changed: true }, true);
    for (const s of ["Take upstream", "Keep mine", "acme"]) expect(changed).toContain(s);
    expect(banner({ upstream_changed: true }, false)).not.toContain("Keep mine");
    expect(banner({ upstream_gone: true }, true)).toContain("Your copy keeps working");
    expect(banner({}, true)).toBe("");
    expect(banner({ upstream_changed: true, hired_from: undefined }, true)).toBe("");
  });
});


describe("card", () => {
  const card = (row: AgentRow, write = true, compareFull = false) => renderToStaticMarkup(
    <AgentCard {...cardProps(row)} write={write} compare={{ on: false, full: compareFull, toggle: () => {} }} />);
  const peek = (row: AgentRow, write = true) => renderToStaticMarkup(<AgentPeek open onClose={() => {}} row={row} write={write} divisions={[{ id: "frontend", name: "Frontend" }]} href="#/agents/x" />);
  test("a built-in shows its source on the card; the peek explains it and offers no write action", () => {
    const html = card(builtin);
    expect(html).toContain("Built-in");
    for (const s of ["Disable", "Enable", "Remove…", "?edit=1"]) expect(html).not.toContain(s);
    expect(html).not.toContain("—");
    const p = peek(builtin);
    for (const s of ["it is part of Claude Code", "Same model as the session that starts it", "Open profile", 'href="#/divisions/frontend"']) expect(p).toContain(s);
    expect(p).toMatch(/<h3[^>]*><svg[^>]*lucide-network/);
  });
  test("a preset card: nickname, role, tagline, a quiet state line and change badges; the model lives in the peek", () => {
    const html = card({ ...preset, customized: ["prompt"], default_changed: true });
    for (const s of ["Cody", ">coder<", "Ships the smallest change that works, with tests.", "Edited by you", "New default available", 'aria-label="Peek at Cody"']) expect(html).toContain(s);
    // Active is the normal case, so it is not a badge; the model is not repeated on the card.
    for (const s of [">Active<", "Model", "Used by"]) expect(html).not.toContain(s);
    expect(html).toContain('data-avatar="coder"');
    expect(card({ ...preset, customized: ["prompt"] })).not.toContain("New default available");
    for (const s of ["Good for", "Model", "Last used", "30 days"]) expect(peek(preset)).toContain(s);
  });
  test("a custom agent shows its own name and description, no persona facts", () => {
    const html = card({ ...custom, description: "Reviews UI copy" });
    expect(html).toContain("ui-ux");
    expect(html).toContain("Reviews UI copy");
    expect(html).not.toContain("Good for");
    expect(html).not.toContain("Edited by you");
    expect(html).not.toContain("New default available");
  });
  test("a disabled agent says Off and its face is greyscale", () => {
    const html = card({ ...preset, status: "disabled" });
    expect(html).toContain("Off");
    expect(html).toContain("data-off");
    expect(html).toContain("grayscale");
  });
  test("phone layout: smaller face, 44 px targets, no button inside a link", () => {
    const html = card(preset);
    expect(html).toContain("sm:hidden");
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toContain("max-sm:size-11");
    expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<button/);
  });
  test("actions only where they work", () => {
    expect(card(preset)).toContain("Disable");
    expect(card(preset)).not.toContain("Remove…");
    expect(card(custom)).toContain("Remove…");
    expect(card(plugin)).toContain("Open in plugin");
    expect(card(preset, false)).not.toContain("?edit=1");
  });
  test("a full comparison says why Compare is off", () => {
    expect(card(preset, true, true)).toContain("Three agents are already being compared");
  });
});

