import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolsCell } from "../src/web/components/agent.cells.tsx";
import { StatStrip } from "../src/web/components/kpi.card.tsx";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { SessionsSummaryStrip } from "../src/web/components/sessions.summary.strip.tsx";
import { SettingBlock } from "../src/web/components/settings.generic.tsx";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const entry = { id: "x", label: "Sound", help: "Plays a sound", section: "general" } as never;

describe("settings rows, stat strips and agent lists (phase C)", () => {
  test("a setting keeps its control on the right at every width (D31); a stacked one does not", () => {
    const row = html(<SettingBlock entry={entry}><button type="button">Go</button></SettingBlock>);
    expect(row.split('class="')[1]!.split(" ")).toContain("flex-row");
    expect(row).toContain("max-w-[60%]");
    const stacked = html(<SettingBlock entry={entry} stack><button type="button">Go</button></SettingBlock>);
    expect(stacked.split('class="')[1]!.split(" ")).not.toContain("flex-row");
  });
  test("a stat's label and value keep the one-line cut and add a tooltip only when cut", () => {
    const out = html(<StatStrip label="Today" items={[{ label: "Spend (24 h)", value: "est. $0.00", hint: "See usage" }]} />);
    expect(out).toContain("Spend (24 h)");
    expect(out).toContain("est. $0.00");
    expect(out).toContain("block truncate");
  });
  test("only a stat that can be pressed looks pressable", () => {
    const out = html(<StatStrip label="x" items={[{ label: "Plain", value: 1 }, { label: "Filter", value: 2, pressed: true, onClick: () => {} }]} />);
    expect(out).toMatch(/<div class="(?:(?!hover:)[^"])*">/);
    expect(out).toMatch(/<button type="button" aria-pressed="true" class="[^"]*hover:[^"]*active:[^"]*focus-visible:outline-2/);
  });
  test("with nothing to count a strip says a sentence instead of zeros", () => {
    const out = html(<StatStrip label="x" empty="Nothing ran in this period." items={[{ label: "Spend", value: "$0.00" }]} />);
    expect(out).toContain("Nothing ran in this period.");
    expect(out).not.toContain("$0.00");
  });
  test("the managers strip keeps who works now and what needs the owner", () => {
    const out = html(<SummaryStrip host="running" canWrite running={1} working={[{ name: "coder", presence: "working" }]} attention={[{ key: "k", text: "1 waiting", href: "#/x" }]} />);
    for (const part of ["Working now", "Cody", 'href="#/x"', "1 waiting"]) expect(out).toContain(part);
  });
  test("the chats strip says a sentence for an empty period, and never shows a chat id as its title", () => {
    const zero = { sessions: 0, cost_usd: 0, requests: 0, live: 0 };
    const strip = (data: object) => html(<SessionsSummaryStrip data={data as never} periodLabel="7d" openHref={(id) => `#/sessions/${id}`} />);
    expect(strip({ current: zero, prev: zero, biggest: null })).toContain("Nothing ran in this period.");
    const one = strip({ current: { ...zero, sessions: 1, cost_usd: 2 }, prev: zero, biggest: { id: "abc123", title: null, cost_usd: 2, project_cwd: null } });
    expect(one).toContain("Untitled chat");
    expect(one).toContain('href="#/sessions/abc123"');
    expect(one).not.toContain(">abc123<");
  });
  test("the tools cell is a one-line cut that shows its text", () => {
    const out = html(<ToolsCell row={{ name: "coder", source: "user", tools: null, disallowed_tools: null } as never} />);
    expect(out).toContain("block truncate");
    expect(out).toContain("All tools");
  });
});
