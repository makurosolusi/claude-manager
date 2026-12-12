import { expect, test } from "bun:test";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShellChip } from "../src/web/components/shell.chip.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { NowItem } from "../src/web/components/work.board.tsx";
import { chipText, chipTone, shellOfRow } from "../src/web/lib/shells.view.ts";
import type { ShellInfo } from "../src/host/shells.types.ts";
import type { NowRow } from "../src/board/board.types.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");
const MIN = 60_000;
const CMD = "bun src/cli.ts eval run --quick --role coder";
export const shell = (over: Partial<ShellInfo> = {}): ShellInfo => ({ taskId: "b1", cmd: CMD, cwd: "/work/app", startedBy: "manager", managerId: "m1", startedAt: T0, state: "ok", ...over });
const run = { taskId: "b1", label: "running bun src/cli.ts eval run", since: T0 };

test("chip text: progress with ETA, progress alone, elapsed against expected, nothing without either", () => {
  expect(chipText(shell({ progress: { done: 7, total: 40, etaMs: 18 * MIN } }), T0)).toBe("7/40 · ~18m left");
  expect(chipText(shell({ progress: { done: 7, total: 40 } }), T0)).toBe("7/40");
  expect(chipText(shell({ expectedMs: 10 * MIN }), T0 + 24 * MIN)).toBe("24m / ~10m");
  expect(chipText(shell({ expectedMs: 10 * MIN }), T0 + 90 * 1000)).toBe("1m / ~10m");
  expect(chipText(shell({ expectedMs: 90 * MIN }), T0 + 65 * MIN)).toBe("1h 05m / ~1h 30m");
  expect(chipText(shell(), T0 + MIN)).toBeNull();
  expect(chipText(undefined, T0)).toBeNull();
});

test("chip tone: amber when late, red when very late, none while ok", () => {
  expect(chipTone("ok")).toBeNull();
  expect(chipTone("late")).toBe("warning");
  expect(chipTone("very-late")).toBe("danger");
  expect(chipTone(undefined)).toBeNull();
});

test("the chip carries the host's text and the late and very-late colours", () => {
  const html = (info: ShellInfo) => renderToStaticMarkup(<ShellChip shell={run} info={info} onOpen={() => {}} />);
  expect(html(shell({ progress: { done: 7, total: 40, etaMs: 18 * MIN } }))).toContain("7/40 · ~18m left");
  const ok = html(shell({ expectedMs: 10 * MIN }));
  expect(ok).not.toContain("tone-warning");
  expect(ok).not.toContain("tone-danger");
  expect(html(shell({ expectedMs: 10 * MIN, state: "late" }))).toContain("bg-tone-warning-bg");
  const red = html(shell({ expectedMs: 10 * MIN, state: "very-late" }));
  expect(red).toContain("bg-tone-danger-bg");
  expect(red).toContain("very late");
});

test("a chip without host data keeps the plain clock", () => {
  const html = renderToStaticMarkup(<ShellChip shell={run} onOpen={() => {}} />);
  expect(html).toMatch(/\d+[ms]/);
  expect(html).toContain("running bun src/cli.ts eval run");
});

test("the chip is one real button with the full command in its name; a click opens the drawer, Enter and Space do as on any button", () => {
  const opened: string[] = [];
  const el = ShellChip({ shell: run, info: shell(), onOpen: (id) => opened.push(id) });
  expect(isValidElement(el)).toBe(true);
  const b = el as { type: string; props: { type: string; onClick: () => void; onKeyDown?: unknown; className: string; "aria-label": string } };
  expect(b.type).toBe("button");
  expect(b.props.type).toBe("button");
  expect(b.props["aria-label"]).toContain(CMD);
  expect(b.props.className).toContain("hover:bg-accent");
  expect(b.props.className).toContain("cursor-pointer");
  expect(b.props.onKeyDown).toBeUndefined(); // a native button turns Enter and Space into this same click
  b.props.onClick();
  expect(opened).toEqual(["b1"]);
});

test("without an opener the chip stays plain text, not a dead button", () => {
  const html = renderToStaticMarkup(<ShellChip shell={run} info={shell()} />);
  expect(html).not.toContain("<button");
});

test("the strip lists each shell chip as a button when it can open them", () => {
  const strip = (open?: (id: string) => void) => renderToStaticMarkup(
    <ActivityStrip speaker={{ name: "max", nickname: "Max" } as never} live mood="waiting" label="Waiting on a background command" bots={[]} shells={[run]} shellInfos={[shell({ progress: { done: 3, total: 9 } })]} onOpenShell={open} />);
  expect(strip(() => {})).toContain("3/9");
  expect(strip(() => {})).toContain("<button");
  expect(strip()).not.toContain("Open details");
});

test("a board shell row matches its shell by command (also a cut one) and opens it", () => {
  const list = [shell(), shell({ taskId: "b2", cmd: "bun test" })];
  expect(shellOfRow(list, CMD)?.taskId).toBe("b1");
  expect(shellOfRow(list, `${CMD.slice(0, 20)}…`)?.taskId).toBe("b1");
  expect(shellOfRow(list, "other")).toBeUndefined();
  const row: NowRow = { kind: "shell", who: "shell", task: "", last: CMD, stalled: false };
  const open = renderToStaticMarkup(<NowItem row={row} onOpen={() => {}} />);
  expect(open).toContain("<button");
  expect(open).toContain(`Background command: ${CMD}`);
  expect(renderToStaticMarkup(<NowItem row={row} />)).not.toContain("<button");
});
