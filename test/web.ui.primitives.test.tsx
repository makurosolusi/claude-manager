import { afterEach, describe, expect, test } from "bun:test";
import { Inbox } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotIdentity } from "../src/web/components/bot.identity.tsx";
import { EmptyState } from "../src/web/components/empty.state.tsx";
import { FaceStack } from "../src/web/components/face.stack.tsx";
import { Sheet } from "../src/web/components/job.sheet.tsx";
import { StatStrip } from "../src/web/components/kpi.card.tsx";
import { PageHeader, PageTabs } from "../src/web/components/page.header.tsx";
import { SidePanel } from "../src/web/components/side.panel.tsx";
import { StatusPill } from "../src/web/components/status.pill.tsx";
import { Toast } from "../src/web/components/toaster.tsx";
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
  test("presence: a ring and a spoken label; only working pulses", () => {
    const working = html(<BotIdentity name="coder" presence="working" />);
    expect(working).toContain("ring-tone-info");
    expect(working).toContain("animate-pulse");
    expect(working).toContain('<span class="sr-only">, Working</span>');
    const idle = html(<BotIdentity name="coder" presence="idle" />);
    expect(idle).toContain("ring-tone-success");
    expect(idle).not.toContain("animate-pulse");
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
  test("no +N when everyone fits, a pulse only when live, nothing for an empty list", () => {
    const out = html(<FaceStack bots={bots.slice(0, 2)} label="Working now" />);
    expect(out).toContain('aria-label="Working now: Max and Cody"');
    expect(out).not.toContain("Show all");
    expect(out).not.toContain("animate-pulse");
    expect(html(<FaceStack bots={bots.slice(0, 2)} label="Working now" live />)).toContain("animate-pulse");
    expect(html(<FaceStack bots={[]} label="Nobody" />)).toBe("");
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
  test("working pulses, pending replaces the label, dot variant has no capsule", () => {
    expect(html(<StatusPill status={managerStatus(rec("working"), NOW)} />)).toContain("animate-pulse");
    expect(html(<StatusPill status="offline" pending="Stopping…" />)).toContain("Stopping…");
    expect(html(<StatusPill status="idle" variant="dot" />)).not.toContain("rounded-full border");
  });
});

describe("PageHeader and PageTabs", () => {
  test("tabs render under the title", () => {
    const out = html(<PageHeader title="Managers" description="Who runs what" tabs={<PageTabs label="Views" idBase="m" value="list" onChange={noop} tabs={[{ id: "list", label: "List" }, { id: "live", label: "Live", count: 2 }]} />} />);
    expect(out.indexOf("<h1")).toBeLessThan(out.indexOf('role="tablist"'));
    expect(out).toContain('id="m-tab-list" type="button" role="tab" aria-selected="true" aria-controls="m-panel-list" tabindex="0"');
    expect(out).toContain('aria-selected="false" aria-controls="m-panel-live" tabindex="-1"');
    expect(out).toContain(">2<");
  });
  test("without tabs the header is unchanged", () => {
    expect(html(<PageHeader title="Logs" />)).not.toContain("tablist");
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
