import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatOptionsView } from "../src/web/components/workspace.chips.tsx";
import { TeamHero } from "../src/web/components/workspace.hero.tsx";
import { NewChat } from "../src/web/components/workspace.new.tsx";
import { AGENTS_MIGRATED_KEY, migrateSavedAgents, newChatAgent, resolveAgent, type TeamChoices } from "../src/web/lib/workspace.agent.ts";
import { DraftCarry } from "../src/web/lib/workspace.draft.ts";
import { failureActions, startFirstChat, TITLE_MAX, type StartDeps } from "../src/web/lib/workspace.new.start.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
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
    expect(out).toContain('aria-label="Role: Manager"'); // the composer's Options names the agent the hero shows
    const hero = renderToStaticMarkup(<TeamHero hero={heroOf("division:web", { items: [{ id: "web", name: "Web", purpose: "", manager: "manager", agent: "web-manager", implicit: false, roster: [], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [] }], pool: [] })} cards={[]} onPick={() => {}} busy={new Set()} onAsk={() => {}} />);
    expect(hero).toContain("Use plain Claude");
    expect(renderToStaticMarkup(<TeamHero hero={PLAIN} cards={[]} onPick={() => {}} busy={new Set()} onAsk={() => {}} />)).not.toContain("Use plain Claude");
    const live = (busy: ReadonlySet<string> | null, spendUsd?: number) => renderToStaticMarkup(<TeamHero hero={heroOf("division:web", { items: [{ id: "web", name: "Web", purpose: "", manager: "manager", agent: "web-manager", implicit: false, roster: [], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [] }], pool: [] })} cards={[]} onPick={() => {}} busy={busy} spendUsd={spendUsd} onAsk={() => {}} />);
    // Free has a still cup, unread has a question mark, today's spend has coins.
    expect(live(new Set())).toMatch(/data-act="idle"[^>]*data-still.*?Everyone is free/s);
    expect(live(null)).toMatch(/lucide-circle-(question-mark|help)/);
    expect(live(null)).not.toContain('data-act="idle"');
    expect(live(new Set(), 1.5)).toMatch(/lucide-coins.*?spent by this team today/s);
    expect(live(new Set())).not.toContain("lucide-coins");
  });

  test("Options names plain Claude as such, and an unlisted team as a team", () => {
    const options = (value: "claude" | "division:web") => renderToStaticMarkup(<ChatOptionsView role={{ value, cwd: "/p", confirm: false, onPick: () => {} }} model={{ picked: undefined, name: undefined, busy: false, onPick: () => {} }}
      mode={{ shown: null, isDefault: false, running: null, usual: null, onPick: () => {} }} />);
    expect(options("claude")).toContain('aria-label="Role: Plain Claude"');
    expect(options("claude")).toContain(">Plain Claude<");
    expect(options("division:web")).toContain('aria-label="Role: Team"');
    // A narrow box shows the short name instead of a cut one.
    expect(options("claude")).toContain('<span class="hidden @max-[26rem]/box:inline">Claude</span>');
    expect(options("division:web")).not.toContain(">Claude</span>");
  });

  test("the phone's one button shortens plain Claude too, and its name keeps it whole", () => {
    const html = renderToStaticMarkup(<ChatOptionsView one role={{ value: "claude", cwd: "/p", confirm: false, onPick: () => {} }} model={{ picked: undefined, name: undefined, busy: false, onPick: () => {} }}
      mode={{ shown: null, isDefault: false, running: null, usual: null, onPick: () => {} }} />);
    expect(html).toContain('<span class="hidden @max-[26rem]/box:inline">Claude</span> ·</span>');
    expect(html).toContain('aria-label="Options: Plain Claude');
  });
});

describe("useNewChatAgent state (newChatAgent)", () => {
  const saved = (m: Record<string, string>) => (id: string) => m[id] as never;
  test("an on-screen pick beats the link; another project's pick and teams are never borrowed", () => {
    const c = { root: "a", value: choices({ projectDefault: "web" }) };
    expect(newChatAgent("a", "manager", { choices: c }, saved({}))).toBe("manager"); // the link
    expect(newChatAgent("a", "manager", { choices: c, picked: { root: "a", key: "claude" } }, saved({}))).toBe("claude"); // picked after it
    expect(newChatAgent("b", null, { choices: c, picked: { root: "a", key: "claude" } }, saved({}))).toBeNull(); // b's teams not read yet
    expect(newChatAgent("b", null, { choices: c }, saved({ b: "claude" }))).toBe("claude"); // b's own saved pick
    expect(newChatAgent("a", null, { choices: c }, saved({}))).toBe("division:web");
    expect(newChatAgent(undefined, "manager", {}, saved({}))).toBeNull();
  });

  test("one-time migration clears saved Manager values the old page wrote from links, keeps real picks, runs once", () => {
    const m = new Map<string, string>([["cm-workspace-agent:a", "manager"], ["cm-workspace-agent:b", "division:web"], ["cm-workspace-agent:c", "claude"], ["other", "manager"]]);
    const store = { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    migrateSavedAgents(store);
    expect([...m.entries()]).toEqual([["cm-workspace-agent:b", "division:web"], ["cm-workspace-agent:c", "claude"], ["other", "manager"], [AGENTS_MIGRATED_KEY, "1"]]);
    m.set("cm-workspace-agent:a", "manager"); // a real pick made after the migration
    migrateSavedAgents(store);
    expect(m.get("cm-workspace-agent:a")).toBe("manager");
  });
});

describe("a failed first message", () => {
  const deps = (fail: "start" | "send" | null, asked: string[]): StartDeps => ({
    startChat: async (_cwd, key) => { asked.push(key); if (fail === "start") throw new ManagersApiError("POST", "/api/managers", 500, "manager agent failed to start"); return { id: "m1" } as never; },
    setManagerModel: async () => ({}) as never, setManagerEffort: async () => ({}) as never, setPermissionMode: async () => ({}) as never,
    send: async () => { if (fail === "send") throw new Error("send failed"); return { uuid: "u" }; },
    rename: async () => ({}) as never,
  });
  const msg = { text: "plan it", images: [], mode: null };

  test("keeps its agent; Retry reuses it; plain Claude only on a click, for that message", async () => {
    const asked: string[] = [];
    const r = await startFirstChat("/p", "manager", msg, deps("start", asked));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure).toMatchObject({ key: "manager", started: false, detail: "manager agent failed to start" });
    const reruns: string[] = [];
    const act = failureActions(r.failure, (k) => reruns.push(k));
    expect(reruns).toEqual([]); // nothing switches on its own
    act.retry();
    act.plain!();
    expect(reruns).toEqual(["manager", "claude"]);
    expect(asked).toEqual(["manager"]);
  });

  test("no plain offer once the team started (the send failed) or when plain was the agent", async () => {
    const r = await startFirstChat("/p", "manager", msg, deps("send", []));
    expect(!r.ok && r.failure.started).toBe(true);
    if (!r.ok) expect(failureActions(r.failure, () => {}).plain).toBeUndefined();
    expect(failureActions({ detail: "x", key: "claude", started: false }, () => {}).plain).toBeUndefined();
    expect(await startFirstChat("/p", "division:web", msg, deps(null, []))).toEqual({ ok: true, id: "m1" });
  });
});

describe("the first message as the chat's name", () => {
  const named = async (text: string) => {
    const renames: [string, string | null][] = [];
    const d: StartDeps = {
      startChat: async () => ({ id: "m1" }) as never, setManagerModel: async () => ({}) as never, setManagerEffort: async () => ({}) as never, setPermissionMode: async () => ({}) as never,
      send: async () => ({ uuid: "u" }), rename: async (id, name) => { renames.push([id, name]); return {} as never; },
    };
    expect(await startFirstChat("/p", "claude", { text, images: [], mode: null }, d)).toEqual({ ok: true, id: "m1" });
    return renames;
  };

  test("a message within 60 characters is saved as the name, whitespace folded", async () => {
    expect(await named("  fix the\n login   bug ")).toEqual([["m1", "fix the login bug"]]);
    const sixty = "a".repeat(TITLE_MAX);
    expect(await named(sixty)).toEqual([["m1", sixty]]);
  });

  test("a longer message sends no rename, so the host's own title is used instead of a cut-off one", async () => {
    expect(await named("a".repeat(TITLE_MAX + 1))).toEqual([]);
    expect(await named("please refactor the authentication module so that sessions expire correctly")).toEqual([]);
    expect(await named("   ")).toEqual([]);
  });
});

describe("draft carry (DraftCarry)", () => {
  test("Open folder carries the typed draft to the folder it lands on, once", () => {
    const d = new DraftCarry();
    d.typed("plan the login feature");
    expect(d.carry(true)).toBe("plan the login feature"); // ?opened= pending: captured before the screen unmounts
    d.left(); // the new-chat screen made way for the loading state
    expect(d.carry(false)).toBe("plan the login feature"); // the opened folder's screen starts with it
    d.settled();
    expect(d.carry(false)).toBeUndefined();
  });

  test("an abandoned draft (project switched, chat opened, sent) never shows up in a folder opened later", () => {
    const d = new DraftCarry();
    d.typed("old idea");
    d.left(); // switched project: the screen unmounted
    expect(d.carry(true)).toBeUndefined();
    d.settled();
    d.typed("sent text");
    d.typed(""); // a send clears the box
    expect(d.carry(true)).toBeUndefined();
  });
});
