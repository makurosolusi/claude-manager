// A coloured dot never stands for a thing or a state: its picture does, in the same colour (T-1973, docs/plans/marks-everywhere.md).
import { describe, expect, test } from "bun:test";
import { Brain, CircleCheck, CircleHelp, CircleStop, LogIn, OctagonX, Pencil, ShieldAlert, SkipForward, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { ScopeChip } from "../src/web/components/agent.cells.tsx";
import { ResetMark } from "../src/web/components/agent.form.reset.tsx";
import { ToolsPanel } from "../src/web/components/agent.panels.tsx";
import { AgentsTeamHeader } from "../src/web/components/agents.team.header.tsx";
import { HistorySteps } from "../src/web/components/browser.history.steps.tsx";
import { CentralProjects } from "../src/web/components/central.projects.tsx";
import { LastRun } from "../src/web/components/jobs.float.list.tsx";
import { ContextPct } from "../src/web/components/manager.session.header.tsx";
import { StatusMark, StatusPill } from "../src/web/components/status.pill.tsx";
import { TierTable } from "../src/web/components/tier.table.tsx";
import { StatusLine } from "../src/web/components/voice.status.tsx";
import { statusOf } from "../src/web/lib/browser.view.ts";
import { iconOf } from "../src/web/lib/divisions.view.ts";
import type { RowStatus } from "../src/web/lib/managers.status.ts";

const cls = (I: LucideIcon) => html(<I />).match(/lucide-[a-z0-9-]+/)![0];
const noDot = (out: string) => expect(out).not.toMatch(/size-(1\.5|2|2\.5) (shrink-0 |flex-none )?rounded-full/);
const shows = (out: string, I: LucideIcon) => { expect(out).toContain(cls(I)); noDot(out); };
const row = (key: RowStatus["key"], tone: RowStatus["tone"]): RowStatus => ({ key, tone, label: key });

describe("status pictures", () => {
  test("an ended chat, one the owner stopped and one an error stopped differ", () => {
    shows(html(<StatusMark status={row("ended", "neutral")} />), CircleCheck);
    shows(html(<StatusMark status={row("stopped", "neutral")} />), CircleStop);
    expect(html(<StatusMark status={row("stopped", "danger")} />)).toContain('data-act="failed"');
  });

  test("a login window and the owner's own browser have their own picture, and the label stays", () => {
    const base = { control: "agent" as const, attention: null, attached: null };
    const login = html(<StatusPill status={statusOf({ ...base, headed: true, startedBy: "owner", login: false })} />);
    shows(login, LogIn);
    expect(login).toContain("Login window");
    shows(html(<StatusPill status={statusOf({ ...base, headed: false, startedBy: "owner", login: false })} />), UserRound);
  });

  test("Central says Not checked with a question mark and Off with a stop", () => {
    const project = { cwd: "/p/shop", project: "shop", openTasks: 0, manager: null } as never;
    const rows = [] as never[];
    const off = html(<CentralProjects projects={[project]} more={0} rows={rows} needs={[]} now={0} onNavigate={() => {}} />);
    shows(off, CircleStop);
    const working = { cwd: "/p/api", project: "api", openTasks: 1, manager: { id: "m2", status: "working" } } as never;
    const unchecked = html(<CentralProjects projects={[working]} more={0} rows={rows} needs={[{ kind: "question", managerId: "m2" } as never]} now={0} unchecked onNavigate={() => {}} />);
    shows(unchecked, CircleHelp);
  });
});

describe("other former dots", () => {
  test("a team chip shows the team's own picture in its colour", () => {
    const division = { id: "docs", name: "Docs", implicit: false, color: "green", icon: "book", template: null, roster: ["writer"] } as never;
    const out = html(<AgentsTeamHeader rows={[]} divisions={[division]} />);
    shows(out, iconOf({ icon: "book" }));
    expect(out).toContain("text-green-500");
  });

  test("context shows the memory picture in the level's tone and keeps the number", () => {
    const out = html(<ContextPct pct={85} />);
    shows(out, Brain);
    expect(out).toContain("85%");
    expect(out).toMatch(/text-tone-(warning|danger)/);
  });

  test("scope, edited, rerouted, risky tools and a skipped run", () => {
    shows(html(<ScopeChip scope={{ scope: "user", state: "missing", path: "/a" } as never} />), TriangleAlert);
    expect(html(<ScopeChip scope={{ scope: "user", state: "installed", path: "/a" } as never} />)).not.toContain("<svg");
    shows(html(<ResetMark edited label="Model" onReset={() => {}} />), Pencil);
    const tools = html(<ToolsPanel agent={{ tools: ["Bash"], kind: "preset" } as never} />);
    shows(tools, ShieldAlert);
    expect(tools.split(cls(ShieldAlert)).length - 1).toBe(2); // the chip and its legend
    shows(html(<LastRun run={{ status: "skipped", startedAt: "2026-12-27T00:00:00Z" } as never} now={0} />), SkipForward);
  });

  test("a recording's failed step carries its outcome on the dot's line", () => {
    const step = { n: 1, session: "s", ts: 0, verb: "click", target: "#a", result: "error" } as never;
    const out = html(<HistorySteps rows={[step]} />);
    shows(out, OctagonX);
    expect(out).toContain("absolute top-3 left-1");
  });

  test("voice: loading moves, ready and failed are still pictures", () => {
    expect(html(<StatusLine view={undefined} disabled={false} onRetry={() => {}} />)).toContain('data-act="look"');
    shows(html(<StatusLine view={undefined} error={new Error("down")} disabled={false} onRetry={() => {}} />), OctagonX);
  });

  test("the voice notice line is indented and small, as two separate classes", () => {
    const view = { providers: [], listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0, notice: "Using the fallback engine" } as never;
    const out = html(<StatusLine view={view} disabled={false} onRetry={() => {}} />);
    const classes = out.match(/<p class="([^"]*)">Using the fallback engine</)![1]!.split(" ");
    expect(classes).toContain("pl-6");
    expect(classes).toContain("text-sm");
  });

  test("a model row in the tier table shows its family's picture", () => {
    const sums = { requests: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 1, unpriced: 0, share: 1 };
    const out = html(<TierTable tiers={undefined} rows={[{ tier: "work", ...sums, models: [{ model: "claude-sonnet-5-6", ...sums }] } as never]} />);
    expect(out).toContain("data-family");
    noDot(out);
  });
});
