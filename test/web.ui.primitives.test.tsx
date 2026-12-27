import { afterEach, describe, expect, test } from "bun:test";
import { Inbox } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotIdentity } from "../src/web/components/bot.identity.tsx";
import { EmptyState } from "../src/web/components/empty.state.tsx";
import { compile } from "tailwindcss";
import { FaceStack } from "../src/web/components/face.stack.tsx";
import { LiveDot } from "../src/web/components/live.dot.tsx";
import { PanelSection } from "../src/web/components/panel.section.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, showMoreSlice, useShowMore } from "../src/web/components/show.more.tsx";
import { Sheet } from "../src/web/components/job.sheet.tsx";
import { StatStrip } from "../src/web/components/kpi.card.tsx";
import { PageHeader } from "../src/web/components/page.header.tsx";
import { Tabs } from "../src/web/components/ui/tabs.tsx";
import { SidePanel } from "../src/web/components/side.panel.tsx";
import { StatusPill } from "../src/web/components/status.pill.tsx";
import { Toast } from "../src/web/components/toaster.tsx";
import { cn } from "../src/web/lib/cn.ts";
import { botName, PRESENCE, presenceOf, personaFor } from "../src/web/lib/bot.persona.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { HOST_STATUS_WORDS, modelWords, TIER_WORDS } from "../src/web/lib/plain.words.ts";
import { changeWords } from "../src/web/lib/protection.text.ts";
import { loadLayout, saveLayout, urlValue } from "../src/web/lib/use.layout.pref.ts";
import * as oldPersona from "../src/web/lib/workspace.persona.ts";

const noop = () => {};
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const NOW = Date.parse("2026-12-05T10:00:00.000Z"); // test-only
const rec = (status: "working" | "waiting" | "needs_you" | "exited") => ({ status, exit: null, lastEventAt: null, createdAt: "2026-12-05T09:00:00.000Z" });

describe("bot persona", () => {
  test("the old path re-exports the same helpers", () => {
    expect(oldPersona.personaFor).toBe(personaFor);
    expect(oldPersona.speakerOf({ manager: "manager", name: "Frontend", implicit: false }).nickname).toBe("Max");
  });
  test("one name per bot: presets get their nickname, a custom agent keeps its name", () => {
    expect(botName("coder")).toBe("Cody");
    expect(botName("manager")).toBe("Max");
    expect(botName("coder", "custom")).toBe("coder");
    expect(botName("billing-bot")).toBe("billing-bot");
  });
  test("manager statuses map onto presence", () => {
    expect(["working", "starting", "needs_you", "stuck", "idle", "sleeping", "crashed"].map((k) => presenceOf(k as never))).toEqual(["working", "working", "waiting", "waiting", "idle", "offline", "offline"]);
    expect(PRESENCE.waiting.label).toBe("Needs you");
  });
});

describe("BotIdentity", () => {
  test("face, nickname and the muted line; the line is dropped at sm", () => {
    const md = html(<BotIdentity name="coder" line="Frontend · shop-web" />);
    expect(md).toContain(">Cody<");
    expect(md).toContain("Frontend · shop-web");
    expect(md).toContain('aria-hidden="true"'); // the face is decorative next to the name
    expect(html(<BotIdentity name="coder" line="x-line" size="sm" />)).not.toContain("x-line");
  });
  test("presence: the activity mark and a spoken label, no ring", () => {
    for (const [presence, act, manager] of [["working", "think", false], ["waiting", "you", true], ["idle", "idle", true]] as const) {
      const out = html(<BotIdentity name="coder" manager={manager} presence={presence} />);
      expect(out).toContain(`data-act="${act}"`);
      expect(out).not.toContain("ring-tone");
      expect(out).not.toContain("animate-pulse");
    }
    expect(html(<BotIdentity name="coder" presence="working" />)).toContain('<span class="sr-only">, Working</span>');
  });
  test("main running as a manager is Max, never 'main'; href makes the name a link", () => {
    expect(html(<BotIdentity name="main" manager />)).toContain(">Max<");
    expect(html(<BotIdentity name="coder" href="#/agents/coder" />)).toContain('<a href="#/agents/coder"');
  });
});

describe("FaceStack", () => {
  const bots = ["manager", "coder", "researcher", "tester", "writer", "reviewer"].map((name) => ({ name }));
  test("shows max faces, names the group and counts the rest in a +N button", () => {
    const out = html(<FaceStack bots={bots} label="Frontend team" max={3} />);
    expect(out).toContain('aria-label="Frontend team: Max, Cody, Rita and 3 more"');
    expect(out).toContain("+3");
    expect(out).toContain('aria-label="Show all 6"');
    expect(out).toContain('popover="auto"');
  });
  test("no +N when everyone fits, a mark only for working or waiting, nothing for an empty list", () => {
    const out = html(<FaceStack bots={bots.slice(0, 2)} label="Working now" />);
    expect(out).toContain('aria-label="Working now: Max and Cody"');
    expect(out).not.toContain("Show all");
    expect(out).not.toContain("data-act");
    expect(html(<FaceStack bots={[{ name: "coder", presence: "working" }]} label="Working now" />)).toContain('data-act="think"');
    expect(html(<FaceStack bots={[]} label="Nobody" />)).toBe("");
  });
  test("each face sits on an opaque tile of its own shape and stands clear of the one before", () => {
    const out = html(<FaceStack bots={[...bots, ...bots]} label="Team" max={5} size={24} />);
    expect(out.match(/rounded-\[26%\] bg-muted ring-2/g)).toHaveLength(5);
    expect(out).toContain('<span class="flex items-center gap-1">');
    expect(out).not.toMatch(/margin-left|z-index/);
    // The +N chip keeps the same 4 px gap.
    expect(out).toContain("+7");
    expect(out).toMatch(/<button[^>]*class="[^"]*\bml-1\b/);
  });
  test("from keeps a custom agent named like a preset under its own name", () => {
    expect(html(<FaceStack bots={[{ name: "coder", from: "custom" }]} label="Team" />)).toContain('aria-label="Team: coder"');
  });
});

describe("StatusPill", () => {
  test("a manager's status and an agent's presence use the same words", () => {
    expect(html(<StatusPill status={managerStatus(rec("waiting"), NOW)} />)).toContain("Idle");
    expect(html(<StatusPill status="idle" />)).toContain("Idle");
    expect(html(<StatusPill status={managerStatus(rec("needs_you"), NOW)} />)).toContain("Needs you");
    expect(html(<StatusPill status="waiting" />)).toContain("Needs you");
  });
  test("an idle agent wears the cup and an offline one the crossed wifi", () => {
    expect(html(<StatusPill status="idle" />)).toContain("lucide-coffee");
    expect(html(<StatusPill status="offline" />)).toContain("lucide-wifi-off");
  });
  test("working shows the think mark, pending replaces the label, dot variant has no capsule", () => {
    expect(html(<StatusPill status={managerStatus(rec("working"), NOW)} />)).toContain('data-act="think"');
    expect(html(<StatusPill status="offline" pending="Stopping…" />)).toContain("Stopping…");
    expect(html(<StatusPill status="idle" variant="dot" />)).not.toContain("rounded-full border");
  });
});

describe("PageHeader and Tabs", () => {
  test("tabs render under the title", () => {
    const out = html(<PageHeader title="Managers" description="Who runs what" tabs={<Tabs label="Views" idBase="m" value="list" onChange={noop} items={[{ id: "list", label: "List" }, { id: "live", label: "Live", count: 2 }]} />} />);
    expect(out.indexOf("<h1")).toBeLessThan(out.indexOf('role="tablist"'));
    expect(out).toContain('id="m-tab-list" type="button" role="tab" aria-selected="true" aria-controls="m-panel-list" tabindex="0"');
    expect(out).toContain('aria-selected="false" aria-controls="m-panel-live" tabindex="-1"');
    expect(out).toContain(">2<");
  });
  test("without tabs the header is unchanged", () => {
    expect(html(<PageHeader title="Logs" />)).not.toContain("tablist");
  });
  test("actions share the title's row and the description comes below", () => {
    const out = html(<PageHeader title="Managers" description="Who runs what" actions={<button>New</button>} />);
    expect(out).toMatch(/<h1[^>]*text-title[^>]*>Managers<\/h1><div[^>]*><button>New<\/button><\/div><\/div><p/);
  });
});

describe("StatStrip", () => {
  test("one strip, linked stats, optional sparkline", () => {
    const out = html(<StatStrip label="This week" items={[{ label: "Spend", value: "$4.20", spark: [1, 2, 3], href: "#/usage" }, { label: "Working", value: 3, hint: "2 managers" }]} />);
    expect(out).toContain('aria-label="This week"');
    expect(out).toContain('href="#/usage"');
    expect(out).toContain("<svg");
    expect(out).toContain("2 managers");
  });
});

describe("SidePanel", () => {
  test("job.sheet's Sheet is the SidePanel; an open panel renders title, description and body", () => {
    expect(Sheet).toBe(SidePanel);
    const out = html(<SidePanel open title="Max" description="Frontend manager" onClose={noop}><p>body</p></SidePanel>);
    expect(out).toContain("<dialog");
    expect(out).toContain(">Max</h2>");
    expect(out).toContain("Frontend manager");
    expect(out).toContain('aria-label="Close"');
    expect(html(<SidePanel open={false} title="Max" onClose={noop}><p>body</p></SidePanel>)).not.toContain("body");
  });
});

describe("EmptyState", () => {
  test("a bot face wins over the icon; a link or a button CTA", () => {
    const withBot = html(<EmptyState title="No managers yet" line="Start one." bot="manager" icon={Inbox} action={{ label: "Start a manager", href: "#/managers?new=1" }} />);
    expect(withBot).toContain("data-avatar=\"manager\"");
    expect(withBot).not.toContain("lucide-inbox");
    expect(withBot).toContain('<a href="#/managers?new=1"');
    const withIcon = html(<EmptyState title="Nothing" icon={Inbox} action={{ label: "Retry", onClick: noop }} size="compact" />);
    expect(withIcon).toContain("lucide-inbox");
    expect(withIcon).toMatch(/<button[^>]*type="button">Retry<\/button>/);
  });
  test("a single action keeps its old markup: no wrapper, mt-2 on the button", () => {
    const out = html(<EmptyState title="Nothing" action={{ label: "Retry", onClick: noop }} />);
    expect(out).toMatch(/<\/p><button[^>]*class="[^"]*mt-2[^"]*"[^>]*>Retry<\/button><\/div>/);
    expect(out).not.toContain("Examples");
  });
  test("a secondary action is an outline button next to the primary", () => {
    const out = html(<EmptyState title="No jobs" action={{ label: "New job", onClick: noop }} secondary={{ label: "Learn more", href: "#/docs" }} />);
    expect(out).toMatch(/<div class="mt-2 flex[^"]*"><button[^>]*>New job<\/button><a href="#\/docs" class="[^"]*border bg-background[^"]*">Learn more<\/a><\/div>/);
  });
  test("example chips are buttons, 44px on phones, and run their action", () => {
    const calls: string[] = [];
    const props = { title: "No reminders", line: "Reminders ping you at a time.", examples: [{ label: "In 1 hour", onClick: () => calls.push("1h") }, { label: "Tomorrow 9:00", onClick: () => calls.push("tmr") }] };
    const out = html(<EmptyState {...props} />);
    expect(out).toContain('<ul aria-label="Examples"');
    expect(out).toMatch(/<button type="button" class="[^"]*max-sm:min-h-touch[^"]*">In 1 hour<\/button>/);
    const chip = findEl(EmptyState(props), (e) => e.type === "button" && e.props.children === "Tomorrow 9:00");
    chip!.props.onClick!();
    expect(calls).toEqual(["tmr"]);
  });
});

/** Depth-first search through host elements' children (does not render function components). */
type Node = React.ReactElement<{ children?: unknown; onClick?: () => void }>;
function findEl(el: unknown, ok: (e: Node) => boolean): Node | null {
  if (Array.isArray(el)) { for (const c of el) { const f = findEl(c, ok); if (f) return f; } return null; }
  if (!el || typeof el !== "object" || !("props" in el)) return null;
  const e = el as Node;
  return ok(e) ? e : findEl(e.props.children, ok);
}

describe("PanelSection", () => {
  test("eyebrow title, count and action", () => {
    const out = html(<PanelSection title="Upcoming" count={3} action={<a href="#/x">All</a>}><p>row</p></PanelSection>);
    expect(out).toContain('<section aria-label="Upcoming"');
    expect(out).toContain("text-eyebrow");
    expect(out).toContain("uppercase");
    expect(out).toContain('aria-label="3 items">3</span>');
    expect(out).toContain('<a href="#/x">All</a>');
    expect(out).toContain("<p>row</p>");
  });
  test("collapsible is a closed details with a 44px summary on phones; defaultOpen opens it", () => {
    const closed = html(<PanelSection title="Earlier today" count={2} collapsible><p>old</p></PanelSection>);
    expect(closed).toMatch(/^<details class="/);
    expect(closed).not.toMatch(/<details[^>]* open/);
    expect(closed).toMatch(/<summary class="[^"]*max-sm:min-h-touch/);
    expect(closed).toContain("motion-safe:transition-transform");
    expect(html(<PanelSection title="Earlier" collapsible defaultOpen>x</PanelSection>)).toMatch(/<details[^>]* open=""/);
  });
  test("no count, no count badge", () => {
    expect(html(<PanelSection title="Now">x</PanelSection>)).not.toContain("tabular-nums");
  });
});

describe("LiveDot", () => {
  test("info pulses by default, behind motion-safe and hidden under reduced motion; text is sr-only", () => {
    const out = html(<LiveDot label="Running" />);
    expect(out).toContain("motion-safe:animate-ping");
    expect(out).toContain("motion-reduce:hidden");
    expect(out).toContain("bg-tone-info");
    expect(out).toContain('<span class="sr-only">Running</span>');
    expect(out).not.toMatch(/(?<!motion-safe:)animate-ping/);
  });
  test("other tones are still unless pulse is set", () => {
    const failed = html(<LiveDot tone="danger" label="Failed" />);
    expect(failed).toContain("bg-tone-danger");
    expect(failed).not.toContain("animate-ping");
    expect(html(<LiveDot tone="warning" label="Due" pulse />)).toContain("animate-ping");
  });
});

describe("ShowMore", () => {
  const items = Array.from({ length: 12 }, (_, i) => i);
  test("caps are widgets 5 and panels 20", () => {
    expect(SHOW_MORE_WIDGET).toBe(5);
    expect(SHOW_MORE_PANEL).toBe(20);
  });
  test("showMoreSlice shows the first N and counts the rest", () => {
    expect(showMoreSlice(items, 5)).toEqual({ visible: [0, 1, 2, 3, 4], left: 7 });
    expect(showMoreSlice(items, 20)).toEqual({ visible: items, left: 0 });
    expect(showMoreSlice([], 5)).toEqual({ visible: [], left: 0 });
  });
  test("the button says how many are left, is a focusable 44px target on phones, and calls onMore", () => {
    let more = 0;
    const out = html(<ShowMore left={7} onMore={() => more++} />);
    expect(out).toMatch(/<button type="button" class="[^"]*focus-ring[^"]*max-sm:min-h-touch[^"]*">Show more \(7 left\)<\/button>/);
    const btn = findEl(ShowMore({ left: 7, onMore: () => more++ }), (e) => e.type === "button");
    btn!.props.onClick!();
    expect(more).toBe(1);
  });
  test("nothing left: no button; a widget's See all link stays", () => {
    expect(html(<ShowMore left={0} onMore={noop} />)).toBe("");
    const out = html(<ShowMore left={0} onMore={noop} seeAll={{ href: "#/jobs" }} />);
    expect(out).not.toContain("Show more");
    expect(out).toMatch(/<a href="#\/jobs" class="[^"]*max-sm:min-h-touch[^"]*">See all<\/a>/);
  });
  test("useShowMore starts at the cap (panel default 20, or initial)", () => {
    const many = Array.from({ length: 30 }, (_, i) => i);
    let got: { visible: number[]; left: number } | null = null;
    const Probe = ({ initial }: { initial?: number }) => { got = useShowMore(many, initial ? { initial } : {}); return null; };
    html(<Probe />);
    expect([got!.visible.length, got!.left]).toEqual([20, 10]);
    html(<Probe initial={SHOW_MORE_WIDGET} />);
    expect([got!.visible.length, got!.left]).toEqual([5, 25]);
  });
});

describe("cn knows the T-563 tokens", () => {
  test("text-eyebrow is a size, not a colour; the new shadows override each other", () => {
    expect(cn("text-eyebrow text-muted-foreground")).toBe("text-eyebrow text-muted-foreground");
    expect(cn("text-ui text-eyebrow")).toBe("text-eyebrow");
    // A type step, not a colour: it stays beside one.
    expect(cn("text-figure text-muted-foreground")).toBe("text-figure text-muted-foreground");
    expect(cn("text-title text-figure")).toBe("text-figure");
    expect(cn("shadow-lg shadow-floating")).toBe("shadow-floating");
    expect(cn("shadow-raised shadow-overlay")).toBe("shadow-overlay");
  });
});

describe("T-563 tokens", () => {
  test("eyebrow size, three elevations, easing, and motion durations that drop to 0 under reduced motion", async () => {
    const tokens = await Bun.file(new URL("../src/web/ui.tokens.css", import.meta.url)).text();
    const { build } = await compile(`@tailwind utilities;\n${tokens}`);
    const css = build(["text-eyebrow", "shadow-raised", "shadow-overlay", "shadow-floating", "ease-out-quick", "ease-in-quick", "duration-(--motion-enter)"]);
    expect(css).toContain("--text-eyebrow: 0.6875rem");
    expect(css).toMatch(/\.text-eyebrow\s*{[^}]*font-size:\s*var\(--text-eyebrow\)/);
    for (const s of ["raised", "overlay", "floating"]) expect(css).toMatch(new RegExp(`\\.shadow-${s}\\s*{[^}]*box-shadow:`));
    expect(css).toContain("--ease-out-quick: cubic-bezier(0.2, 0, 0, 1)");
    expect(css).toMatch(/transition-duration:\s*var\(--motion-enter\)/);
    expect(tokens).toMatch(/--motion-press: 120ms;[\s\S]*--motion-enter: 200ms;[\s\S]*--motion-exit: 150ms;[\s\S]*--motion-layout: 250ms;/);
    expect(tokens).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{\s*:root\s*{[^}]*--motion-enter: 0ms/);
  });
});

describe("Toast", () => {
  test("renders in place without a DOM; danger is an alert, the rest polite", () => {
    expect(html(<Toast tone="success" onClose={noop}>Saved</Toast>)).toContain('role="status"');
    expect(html(<Toast tone="danger" onClose={noop}>Failed</Toast>)).toContain('role="alert"');
    expect(html(<Toast tone="info" onClose={noop}>x</Toast>)).toContain("motion-safe:transition");
  });
});

describe("plain words", () => {
  test("manager changes read as sentences, unknown ops name their area", () => {
    expect(changeWords("managers.start")).toBe("started a manager");
    expect(changeWords("managers.start", true)).toBe("could not start a manager");
    expect(changeWords("config.hostMaxManagers")).toBe("changed the setting hostMaxManagers");
    expect(changeWords("brain.merge")).toBe("made a change (brain)");
  });
  test("models, tiers and host statuses", () => {
    expect(modelWords({ tier: "think" })).toBe(TIER_WORDS.think);
    expect(modelWords({ model: "inherit" })).toBe("Same model as the session");
    expect(modelWords({ tier: "work", model: "opus" })).toBe("Always opus");
    expect(HOST_STATUS_WORDS.waiting).toBe("Idle");
  });
});

describe("URL state", () => {
  const g = globalThis as { localStorage?: unknown };
  afterEach(() => { delete g.localStorage; });
  test("the URL value counts only when it is a known one", () => {
    expect(urlValue("#/divisions?layout=list", "layout", ["grid", "list"])).toBe("list");
    expect(urlValue("#/divisions?layout=junk", "layout", ["grid", "list"])).toBeNull();
    expect(urlValue("#/divisions", "layout", ["grid", "list"])).toBeNull();
  });
  test("storage is the fallback; blocked storage means Grid", () => {
    const m = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    saveLayout("divisions", "list");
    expect(loadLayout("divisions")).toBe("list");
    g.localStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(loadLayout("divisions")).toBe("grid");
  });
});
