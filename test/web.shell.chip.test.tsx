import { expect, test } from "bun:test";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShellChip } from "../src/web/components/shell.chip.tsx";
import { EndedShellRow } from "../src/web/components/shell.ended.tsx";
import { NowItem } from "../src/web/components/work.board.tsx";
import { chipText, chipTone, cmdSummary, groupHolds, jumpToTool, REVEAL_TOOL_EVENT, shellOfRow, toolAnchor } from "../src/web/lib/shells.view.ts";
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

test("the accessible name keeps at most 300 characters of a long command", () => {
  const html = renderToStaticMarkup(<ShellChip shell={run} info={shell({ cmd: `bun ${"x".repeat(3000)}` })} onOpen={() => {}} />);
  const label = html.match(/aria-label="([^"]*)"/)?.[1] ?? "";
  expect(label.length).toBeLessThan(340);
  expect(label).toContain("…");
});

test("jumping to a call first asks its collapsed group to open, then scrolls to the row and highlights it", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, matchMedia: g.matchMedia, raf: g.requestAnimationFrame };
  const classes = new Set<string>();
  const scrolled: string[] = [];
  let rowInPage = false;
  const win = new EventTarget();
  // The group that holds the call opens on the event, which is what puts the row in the page.
  win.addEventListener(REVEAL_TOOL_EVENT, (e) => { if (groupHolds([{ id: "tu9" }], (e as CustomEvent<string>).detail)) rowInPage = true; });
  const row = { scrollIntoView: () => scrolled.push("tu9"), classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)), remove: () => {} } };
  Object.assign(g, {
    window: win, matchMedia: () => ({ matches: true }), requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
    document: { getElementById: (id: string) => (rowInPage && id === toolAnchor("tu9") ? row : null) },
  });
  try {
    expect(await jumpToTool("tu9")).toBe(true);
    expect(scrolled).toEqual(["tu9"]);
    expect(classes.has("ring-2")).toBe(true);
    expect(await jumpToTool("other")).toBe(false);
  } finally {
    Object.assign(g, { window: saved.window, document: saved.document, matchMedia: saved.matchMedia, requestAnimationFrame: saved.raf });
  }
});

test("a board shell row matches its shell by the exact command only, never a prefix, and opens it", () => {
  const list = [shell(), shell({ taskId: "b2", cmd: "bun test" })];
  expect(shellOfRow(list, CMD)?.taskId).toBe("b1");
  expect(shellOfRow(list, `${CMD.slice(0, 20)}…`)).toBeUndefined();
  expect(shellOfRow(list, "bun")).toBeUndefined();
  expect(shellOfRow(list, "other")).toBeUndefined();
  const twice = [shell({ taskId: "r1" }), shell({ taskId: "r2" })]; // the same command run twice
  expect(shellOfRow(twice, CMD, "r2")?.taskId).toBe("r2");
  expect(shellOfRow(twice, CMD, "gone")).toBeUndefined();
  const row: NowRow = { kind: "shell", who: "shell", task: "", last: CMD, stalled: false };
  const open = renderToStaticMarkup(<NowItem row={row} onOpen={() => {}} />);
  expect(open).toContain("<button");
  expect(open).toContain(`Background command: ${CMD}`);
  expect(renderToStaticMarkup(<NowItem row={row} />)).not.toContain("<button");
});

test("cmdSummary keeps the program and subcommand, dropping cd, env prefixes, flags, pipes and chains", () => {
  expect(cmdSummary("git push origin main")).toBe("git push");
  expect(cmdSummary("bun test test/a.test.ts")).toBe("bun test");
  expect(cmdSummary("cd /work/app && git push")).toBe("git push");
  expect(cmdSummary("cd /a && cd b && NODE_ENV=test CI=1 bun test --bail")).toBe("bun test");
  expect(cmdSummary("FOO=bar BAZ=1 npm run build")).toBe("npm run build");
  expect(cmdSummary("bun run dev --port 4100")).toBe("bun run dev");
  expect(cmdSummary("pnpm run build:web && echo ok")).toBe("pnpm run build:web");
  expect(cmdSummary("yarn run --silent dev")).toBe("yarn run");
  expect(cmdSummary("bun run src/cli.ts")).toBe("bun run");
  expect(cmdSummary("docker run alpine")).toBe("docker run");
  expect(cmdSummary("git log --oneline | head -5")).toBe("git log");
  expect(cmdSummary("make build && make test")).toBe("make build");
  expect(cmdSummary("false || echo done")).toBe("false");
  expect(cmdSummary("/usr/bin/env-less ./run.sh")).toBe("env-less");
  expect(cmdSummary("bun src/cli.ts eval run")).toBe("bun");
  expect(cmdSummary("cd /x")).toBe("");
  expect(cmdSummary("")).toBe("");
});

test("the chip names the shell by summary, then task, then progress; the full command is the tooltip", () => {
  const info = shell({ cmd: "cd /work/app && git push origin main", task: { ref: "t1", title: "Ship login" }, expectedMs: 20 * MIN });
  const html = renderToStaticMarkup(<ShellChip shell={run} info={info} onOpen={() => {}} />);
  expect(html).toContain("git push");
  expect(html).toContain("Ship login");
  expect(html).toMatch(/\d+m \/ ~20m/);
  expect(html).toContain('title="cd /work/app &amp;&amp; git push origin main"');
  expect(html.indexOf("git push")).toBeLessThan(html.indexOf("Ship login"));
  expect(html.indexOf("Ship login")).toBeLessThan(html.indexOf("~20m"));
});

test("a helper's command names the helper on the chip, the row, the accessible name and the ended row", () => {
  const info = shell({ cmd: "bun run dev", startedBy: "worker", helper: "coder", helperJob: "Check the tests" });
  for (const layout of ["chip", "row"] as const) {
    const html = renderToStaticMarkup(<ShellChip shell={run} info={info} onOpen={() => {}} layout={layout} />);
    expect(html).toContain("bun run dev · Cody");
    expect(html).toContain('aria-label="Background command of Cody: bun run dev. Open details"');
  }
  const ended = renderToStaticMarkup(<EndedShellRow info={{ ...info, endedAt: T0 + MIN }} managerId="m1" readOnly />);
  expect(ended).toContain("bun run dev · Cody");
});

test("the row caps the name only when a task title stands beside it", () => {
  const row = (info: ShellInfo) => renderToStaticMarkup(<ShellChip shell={run} info={info} layout="row" />);
  expect(row(shell({ task: { ref: "t1", title: "Ship login" } }))).toContain("max-w-[60%]");
  expect(row(shell())).not.toContain("max-w-[60%]");
});

test("the row layout is full width, two lines, and still one button that opens the drawer", () => {
  const opened: string[] = [];
  const info = shell({ cmd: "git push", task: { ref: "t1", title: "Ship login" }, progress: { done: 7, total: 40 } });
  const el = ShellChip({ shell: run, info, onOpen: (id) => opened.push(id), layout: "row" }) as { type: string; props: { className: string; onClick: () => void } };
  expect(el.type).toBe("button");
  expect(el.props.className).toContain("w-full");
  expect(el.props.className).toContain("cursor-pointer");
  el.props.onClick();
  expect(opened).toEqual(["b1"]);
  const html = renderToStaticMarkup(<ShellChip shell={run} info={info} onOpen={() => {}} layout="row" />);
  expect(html).toContain("text-sm");
  expect(html).toContain("text-xs");
  expect(html.indexOf("Ship login")).toBeLessThan(html.indexOf("7/40"));
});
