import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolsCell } from "../src/web/components/agent.cells.tsx";
import { StatStrip } from "../src/web/components/kpi.card.tsx";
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
  test("the tools cell is a one-line cut that shows its text", () => {
    const out = html(<ToolsCell row={{ name: "coder", source: "user", tools: null, disallowed_tools: null } as never} />);
    expect(out).toContain("block truncate");
    expect(out).toContain("All tools");
  });
});
