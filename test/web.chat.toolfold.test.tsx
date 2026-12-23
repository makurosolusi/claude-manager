import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { WorkerPopover } from "../src/web/components/activity.chips.tsx";
import { workStepsLabel } from "../src/web/lib/chat.tool.line.ts";
import type { Chip } from "../src/web/lib/activity.strip.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { plainTaskTitle } from "../src/web/lib/worker.title.ts";

const call = (command: string, over: Partial<ToolCall> = {}): ToolCall => ({ id: `c-${command}`, name: "Bash", input: { command }, status: "done", ...over });

describe("tool rows fold into one quiet line", () => {
  test("labels", () => {
    expect(workStepsLabel(1)).toBe("1 work step");
    expect(workStepsLabel(3)).toBe("3 work steps");
  });
  test("three calls: one collapsed line with the count and the span, no raw command", () => {
    const tools = [call("export PATH=/x && B=wt-1", { startedAt: 0, endedAt: 4000 }), call("git status", { startedAt: 5000, endedAt: 9000 }), call("ls", { startedAt: 10_000, endedAt: 13_000 })];
    const html = renderToStaticMarkup(<ToolGroup tools={tools} />);
    expect(html).toContain("3 work steps");
    expect(html).toContain("· 13s");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("export PATH");
  });
  test("a single call folds too, and opening shows its row", () => {
    const one = [call("export PATH=/x")];
    expect(renderToStaticMarkup(<ToolGroup tools={one} />)).not.toContain("export PATH");
    expect(renderToStaticMarkup(<ToolGroup tools={one} />)).toContain("1 work step");
  });
  test("a running or failed call stays visible under the folded line", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("ok"), call("bad cmd", { status: "error" }), call("live cmd", { status: "running" })]} failedId="c-bad cmd" />);
    expect(html).toContain("bad cmd");
    expect(html).toContain("live cmd");
    expect(html).not.toContain(">ok<");
  });
  test("44 px target below sm and a visible focus ring", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("a"), call("b")]} />);
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toContain("focus-visible:outline-ring");
  });
});

describe("worker chips show the plain task title", () => {
  test("ids and phase labels are dropped", () => {
    expect(plainTaskTitle("T-592 Phase 2B: fix the chip title")).toBe("Fix the chip title");
    expect(plainTaskTitle("T-12 Add login")).toBe("Add login");
    expect(plainTaskTitle("Group D — journey card")).toBe("Journey card");
    expect(plainTaskTitle("Tidy the sidebar")).toBe("Tidy the sidebar");
  });
  test("a title that is only an id or label stays as it is", () => {
    expect(plainTaskTitle("T-592")).toBe("T-592");
    expect(plainTaskTitle("Phase 2B")).toBe("Phase 2B");
  });
  test("the chip reads the plain title; the raw title is only the tooltip", () => {
    const chip: Chip = { taskId: "t1", role: "coder", nick: "Cody", title: "T-592 Phase 2B fix the chip", state: "running", lastTool: null, startedAt: new Date().toISOString() };
    const html = renderToStaticMarkup(<WorkerPopover chip={chip} />);
    expect(html).toContain("Fix the chip");
    expect(html).toContain('title="T-592 Phase 2B fix the chip"');
    expect(html).toContain('aria-label="Cody, Fix the chip, Working"');
    expect(html.replace(/title="[^"]*"/, "")).not.toContain("T-592");
  });
});
