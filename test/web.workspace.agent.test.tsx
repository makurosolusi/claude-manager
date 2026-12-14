import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentChip } from "../src/web/components/workspace.chips.tsx";
import { TeamHero } from "../src/web/components/workspace.hero.tsx";
import { NewChat } from "../src/web/components/workspace.new.tsx";
import { resolveAgent, type TeamChoices } from "../src/web/lib/workspace.agent.ts";
import { heroOf, PLAIN } from "../src/web/lib/workspace.hero.ts";
import { agentKeyOf, readLastAgent, rememberAgent, startFields } from "../src/web/lib/workspace.model.ts";
import { awaitingOpen, pickRoot } from "../src/web/lib/workspace.restore.ts";

// test-only fixtures
const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const choices = (over: Partial<TeamChoices> = {}): TeamChoices => ({ divisions: [{ id: "web" }], ...over });
const root = { id: "/p/proj-a", name: "proj-a", path_display: "~/proj-a" };

describe("resolveAgent: who answers the next new chat", () => {
  test("order: the link, then the saved pick, then the project's default team, then Manager", () => {
    const c = choices({ projectDefault: "web" });
    expect(resolveAgent({ param: "claude", saved: "manager", choices: c })).toBe("claude");
    expect(resolveAgent({ param: null, saved: "manager", choices: c })).toBe("manager");
    expect(resolveAgent({ param: null, choices: c })).toBe("division:web");
    expect(resolveAgent({ param: null, choices: choices() })).toBe("manager");
    expect(resolveAgent({ param: null, choices: choices({ projectDefault: "default" }) })).toBe("manager"); // the implicit Default division
  });

  test("plain Claude only by an explicit choice: a saved plain pick is kept, nothing else ever yields it", () => {
    expect(resolveAgent({ saved: "claude", choices: choices({ projectDefault: "web" }) })).toBe("claude");
    expect(resolveAgent({ param: "nonsense", choices: choices() })).toBe("manager");
    expect(resolveAgent({ choices: { divisions: [] } })).toBe("manager");
  });

  test("a saved or default team that no longer exists is skipped, never replaced by plain Claude", () => {
    expect(resolveAgent({ saved: "division:gone", choices: choices({ projectDefault: "web" }) })).toBe("division:web");
    expect(resolveAgent({ saved: "division:gone", choices: choices() })).toBe("manager");
    expect(resolveAgent({ choices: choices({ projectDefault: "gone" }) })).toBe("manager");
    // The teams could not be read: a saved team is trusted rather than dropped.
    expect(resolveAgent({ saved: "division:gone", choices: { divisions: [], unverified: true } })).toBe("division:gone");
  });

  test("while the project's teams load, only a link or a saved Manager/plain pick is known; otherwise it waits (null)", () => {
    expect(resolveAgent({})).toBeNull();
    expect(resolveAgent({ saved: "division:web" })).toBeNull();
    expect(resolveAgent({ saved: "manager" })).toBe("manager");
    expect(resolveAgent({ saved: "claude" })).toBe("claude");
    expect(resolveAgent({ param: "division:web" })).toBe("division:web");
  });
});

describe("regression: Manager lost on first send", () => {
  test("pick Manager, switch project and back, send: the start body still says manager; the other project starts as Manager too", () => {
    const store = memStore();
    const next = (rootId: string) => resolveAgent({ saved: readLastAgent(rootId, store), choices: choices() });
    rememberAgent("proj-b", "manager", store); // the owner's pick on proj-b
    expect(startFields(next("proj-a")!)).toEqual({ agent: "manager" }); // switched to proj-a: nothing saved there, still Manager
    expect(readLastAgent("proj-a", store)).toBeUndefined(); // and nothing was stored for it implicitly
    expect(startFields(next("proj-b")!)).toEqual({ agent: "manager" }); // back on proj-b, send
  });

  test("open-folder race: the page waits while ?opened= is unresolved, instead of showing the previous project", () => {
    const roots = [{ id: "/p/proj-a" }, { id: "/p/proj-c" }];
    // During the window the page would land on the last project (proj-a): that is why it must not offer a chat.
    expect(pickRoot(roots, null, "/p/proj-a")?.id).toBe("/p/proj-a");
    expect(awaitingOpen("2026-12-14T10:00:00Z", null, false)).toBe(true);
    expect(awaitingOpen(null, null, false)).toBe(false); // resolved: the link was replaced by ?root=
    expect(awaitingOpen("2026-12-14T10:00:00Z", "2026-12-14T10:00:00Z", false)).toBe(false); // not found after a re-read
    expect(awaitingOpen("2026-12-14T10:00:00Z", null, true)).toBe(false); // the re-read failed: the strip says so
  });

  test("a division chat reads as its team even before the divisions list arrives", () => {
    expect(agentKeyOf({ agent: "web-manager" }, [])).toBe("division:web");
    expect(agentKeyOf({ agent: "claude" }, [])).toBe("claude");
  });
});

describe("new-chat screen", () => {
  const html = (agent: Parameters<typeof NewChat>[0]["agent"]) =>
    renderToStaticMarkup(<NewChat root={root} agent={agent} readOnly={false} onAgent={() => {}} onChat={() => {}} />);

  test("unresolved agent: a loading team, Send waits, and plain Claude is never shown as a stand-in", () => {
    const out = html(null);
    expect(out).toContain("Loading your team");
    expect(out).not.toContain("No team");
  });

  test("the hero leads, with plain Claude as a small secondary option; the composer names the same agent", () => {
    const out = html("manager");
    expect(out.indexOf("Your team")).toBeLessThan(out.indexOf("How it works"));
    expect(out).toContain("Agent: Manager"); // the composer chip names the agent the hero shows
    const hero = renderToStaticMarkup(<TeamHero hero={heroOf("division:web", { items: [{ id: "web", name: "Web", purpose: "", manager: "manager", agent: "web-manager", implicit: false, roster: [], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [] }], pool: [] })} cards={[]} onPick={() => {}} busy={new Set()} onAsk={() => {}} />);
    expect(hero).toContain("Use plain Claude");
    expect(renderToStaticMarkup(<TeamHero hero={PLAIN} cards={[]} onPick={() => {}} busy={new Set()} onAsk={() => {}} />)).not.toContain("Use plain Claude");
  });

  test("the agent chip names plain Claude as such, and an unlisted team as a team", () => {
    expect(renderToStaticMarkup(<AgentChip value="claude" cwd="/p" confirm={false} onPick={() => {}} />)).toContain("Agent: Plain Claude");
    expect(renderToStaticMarkup(<AgentChip value="division:web" cwd="/p" confirm={false} onPick={() => {}} />)).toContain("Agent: Team");
  });
});
