import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { WorkerView } from "../src/host/workers.types.ts";
import { LiveWorkers } from "../src/web/components/manager.session.worker.list.tsx";
import { TeamFaces } from "../src/web/components/workspace.dock.team.tsx";
import { TeamView, type TeamProps } from "../src/web/components/workspace.team.tsx";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: the Team part of the card turns pages; the large view shows everyone.

let restore: () => void;
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; });

const names = Array.from({ length: 12 }, (_, i) => `bot-${String(i + 1).padStart(2, "0")}`);
const team = { id: "default", name: "Default", implicit: true, manager: "manager", purpose: "", roster: names } as never;
const props: TeamProps = { team, bots: botsOf({ roster: names }, [], [], {}), managerId: "m1", workers: [], readOnly: true };

const workers = Array.from({ length: 12 }, (_, i): WorkerView => ({
  taskId: `t${i}`, agentId: null, type: "helper", description: `help-${String(i + 1).padStart(2, "0")}`, status: "running",
  by: null, startedAt: "2026-12-25T00:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null,
}));

function mount(node: React.ReactNode) {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(node));
  const shown = (word = "bot") => [...new Set([...box.textContent!.matchAll(new RegExp(`${word}-(\\d\\d)`, "g"))].map((m) => Number(m[1])))];
  return { box, shown };
}

test("in the card 12 helpers show five rows a page; the counts and Stop all cover all 12", () => {
  const p = mount(<TeamFaces {...props} workers={workers} readOnly={false} />);
  expect(p.shown("help")).toEqual([1, 2, 3, 4, 5]);
  expect(p.box.textContent).toContain("Helpers in this chat (12)");
  expect(p.box.textContent).toContain("12 running helpers");
  // The tiny DOM has no dialog methods.
  const proto = Object.getPrototypeOf(p.box) as { showModal?: () => void; focus?: () => void };
  proto.showModal = () => {};
  proto.focus = () => {};
  try {
    flushSync(() => press(p.box, "Stop all helpers"));
    expect(p.box.textContent).toContain("12 running helpers will be stopped.");
    flushSync(() => root!.unmount());
    root = null;
  } finally {
    delete proto.showModal;
    delete proto.focus;
  }
});

test("Next shows other helpers; without a page size the list has no pager", () => {
  const p = mount(<LiveWorkers managerId="m1" workers={workers} readOnly pageSize={5} />);
  flushSync(() => press(p.box, "Next page"));
  expect(p.shown("help")).toEqual([6, 7, 8, 9, 10]);
  flushSync(() => root!.render(<LiveWorkers managerId="m1" workers={workers} readOnly />));
  expect(p.shown("help")).toHaveLength(12);
  expect(p.box.textContent).not.toContain("of 12");
});

test("in the card 12 bots show five a page, Next shows others", () => {
  const p = mount(<TeamFaces {...props} />);
  expect(p.shown()).toEqual([1, 2, 3, 4, 5]);
  expect(p.box.textContent).toContain("1–5 of 12");
  flushSync(() => press(p.box, "Next page"));
  expect(p.shown()).toEqual([6, 7, 8, 9, 10]);
});

test("a bot that starts working does not push the others away while he is in the list; after he left it comes first", () => {
  const view = (working: string[]) => <TeamView {...props} pageSize={5} bots={props.bots.map((b) => (working.includes(b.name) ? { ...b, state: "working" as const } : b))} />;
  const p = mount(view([]));
  const proto = Object.getPrototypeOf(p.box) as { querySelector: () => unknown };
  const query = proto.querySelector;
  try {
    proto.querySelector = () => ({});
    flushSync(() => root!.render(view(["bot-12"])));
    expect(p.shown()).toEqual([1, 2, 3, 4, 5]);
    proto.querySelector = query;
    flushSync(() => root!.render(view(["bot-12", "bot-11"])));
    expect(p.shown()).toEqual([11, 12, 1, 2, 3]);
  } finally { proto.querySelector = query; }
});

test("in the card running helpers come first, then the newest; elsewhere the order stays", () => {
  const mixed = workers.map((w, i): WorkerView => ({ ...w, status: i > 8 ? "running" : "completed", startedAt: `2026-12-25T00:00:${String(i).padStart(2, "0")}.000Z` }));
  const p = mount(<LiveWorkers managerId="m1" workers={mixed} readOnly pageSize={5} />);
  expect(p.shown("help")).toEqual([12, 11, 10, 9, 8]);
  flushSync(() => root!.render(<LiveWorkers managerId="m1" workers={mixed} readOnly />));
  expect(p.shown("help")).toEqual(names.map((_, i) => i + 1));
});

test("elsewhere the whole team shows, with no pager", () => {
  const p = mount(<TeamView {...props} />);
  expect(p.shown()).toHaveLength(12);
  expect(p.box.textContent).not.toContain("of 12");
});
