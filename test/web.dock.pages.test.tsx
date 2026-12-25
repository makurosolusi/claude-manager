import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { CentralHandoffs } from "../src/web/components/central.handoffs.tsx";
import { CentralProjects } from "../src/web/components/central.projects.tsx";
import { ComingView } from "../src/web/components/workspace.dock.coming.tsx";
import { MadeFiles } from "../src/web/components/workspace.dock.images.tsx";
import { NowBody } from "../src/web/components/workspace.dock.now.tsx";
import { WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import type { JobRun, JobView } from "../src/web/lib/jobs.client.ts";
import type { ActiveBot } from "../src/web/lib/workspace.turn.ts";
import type { CentralHandoff, CentralProject } from "../src/host/host.types.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore: () => void;
let root: Root;
let box: HTMLElement;

// The DOM stays for the whole file: React runs a card's effects after the test that drew it.
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => {
  box = tinyBox();
  root = createRoot(box);
});
afterEach(() => flushSync(() => root.unmount()));

const twelve = <T,>(make: (n: number) => T): T[] => Array.from({ length: 12 }, (_, i) => make(i + 1));
const name = (n: number) => `item-${String(n).padStart(2, "0")}`;
/** The numbers of the rows on screen; a row may say its name twice. */
const rows = () => [...new Set([...(box.textContent ?? "").matchAll(/item-(\d\d)/gi)].map((m) => Number(m[1])))];

function pages(card: ReactNode) {
  flushSync(() => root.render(card));
  expect(rows()).toEqual([1, 2, 3, 4, 5]);
  expect(box.textContent).toContain("1–5 of 12");
  flushSync(() => press(box, "Next page"));
  expect(rows()).toEqual([6, 7, 8, 9, 10]);
  expect(box.textContent).toContain("6–10 of 12");
}

test("Work shows 5 of 12 and the next page shows others", () => {
  const steps = twelve((n) => ({ id: `s${n}`, text: name(n), state: "next" as const }));
  pages(createElement(WorkBody, { board: { managerId: "m1", at: "", now: [], steps, debt: [], card: null } }));
});

test("Coming up shows 5 of 12 running jobs and the next page shows others", () => {
  const running = twelve((n) => ({ job: { id: `j${n}`, brief: name(n) } as unknown as JobView, run: { status: "running", startedAt: new Date(0).toISOString() } as unknown as JobRun }));
  const noop = () => {};
  pages(<ComingView c={{ due: [], running, upcoming: [], next: null }} now={0} busy={false} onDone={noop} onSnooze={noop} onMoveAll={noop} />);
});

test("Working now shows 5 of 12 helpers and the next page shows others", () => {
  const bots = twelve((n): ActiveBot => ({ taskId: `t${n}`, name: "coder", nickname: "Cody", step: "Reading", since: new Date(0).toISOString(), task: name(n) }));
  const speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
  pages(<NowBody run={{ speaker, live: false, mood: "done", label: "Done", bots, shells: [], shellInfos: [] }} />);
});

test("Made files shows 5 of 12 and the next page shows others", () => {
  pages(<MadeFiles files={twelve((n) => ({ path: `/x/${n}`, name: name(n), folder: "" }))} />);
});

test("Central's projects show 5 of 12 and the next page shows others", () => {
  const projects = twelve((n) => ({ cwd: `/p/${n}`, project: name(n), manager: null, openTasks: 0 }) as unknown as CentralProject);
  pages(<CentralProjects projects={projects} more={0} rows={[]} needs={[]} now={0} onNavigate={() => {}} />);
});

test("Central's handed out work shows 5 of 12 and the next page shows others", () => {
  const handoffs = twelve((n) => ({ id: `h${n}`, managerId: "m", text: name(n), project: "p", at: 0, tasks: [], sentAt: 0, report: null }) as unknown as CentralHandoff);
  pages(<CentralHandoffs handoffs={handoffs} now={0} onNavigate={() => {}} />);
});
