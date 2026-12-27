import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup as html } from "react-dom/server";
import { ActFace } from "../src/web/components/act.mark.tsx";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";
import { EmptyState } from "../src/web/components/empty.state.tsx";
import { CentralRow } from "../src/web/components/workspace.central.row.tsx";
import { RowMeta } from "../src/web/components/workspace.projects.mark.tsx";
import { HOUSE_LOOK, LOOKS } from "../src/web/managers/manager.looks.ts";
import type { WorkView } from "../src/board/work.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";

const view = (state: WorkView["state"], reason: WorkView["reason"]): WorkView => ({ state, reason, since: null, workers: 0, asks: 0 });
const central = (over: Record<string, unknown> = {}) => ({ id: "c1", cwd: "/p/c", projectKey: "c", status: "idle", central: true, agent: "central", ...over }) as unknown as ManagerRecord;
const centralRow = (list: ManagerRecord[]) => html(<CentralRow managers={list} chatId={undefined} onNavigate={() => {}} />);
/** The colours of the house person's ground and suit. */
const HOUSE = ["#d5c9ee", "#253a5e"];

describe("a manager without a chosen face", () => {
  test("no name of the 100 wears the house look", () => {
    const worn = (l: typeof HOUSE_LOOK) => [l.back, l.suit, l.wear, l.man].join(" ");
    expect([...LOOKS.values()].map(worn)).not.toContain(worn(HOUSE_LOOK));
  });
  test("is the house person, round, 20 px or more, with its name and data-avatar", () => {
    const out = html(<AgentAvatar role="main" manager size={16} />);
    expect(out).toStartWith("<svg");
    expect(out).toContain('width="20"');
    expect(out).toContain("rounded-full");
    expect(out).toContain('data-avatar="manager"');
    expect(out).toContain('aria-label="Max, the manager"');
    expect(out).not.toContain("data-bot");
    for (const colour of HOUSE) expect(out).toContain(colour);
    const hidden = html(<AgentAvatar role="manager" manager decorative />);
    expect(hidden).toContain('aria-hidden="true"');
    expect(hidden).not.toContain("aria-label");
  });
  test("takes its state from the face around it", () => {
    expect(html(<ActFace act="think" size={40}><AgentAvatar role="manager" manager size={40} /></ActFace>)).toContain('data-m="working"');
  });
  test("a chosen face wins, and without the manager prop the profession drawing stays", () => {
    expect(html(<AgentAvatar role="manager" manager icon="bot:king:amber" />)).toContain('data-bot="king"');
    expect(html(<AgentAvatar role="manager" />)).toContain('data-bot="manager"');
    expect(html(<AgentAvatar role="coder" manager />)).toContain('data-bot="coder"');
  });
  test("is what an empty manager card shows", () => {
    expect(html(<EmptyState bot="manager" title="Nothing is running" />)).toContain("data-m=");
    expect(html(<EmptyState bot="coder" title="Nothing" />)).not.toContain("data-m=");
  });
});

describe("the Central row", () => {
  test("shows the record's own face with its state", () => {
    const out = centralRow([central({ animal: "lena", board: { state: view("working", "turn") } })]);
    expect(out).toContain('data-animal="lena"');
    expect(out).toContain('data-m="working"');
    expect(out).toContain('width="28"');
  });
  test("no record, or no known face: the house person", () => {
    for (const list of [[], [central()], [central({ animal: "naga" })]]) {
      const out = centralRow(list);
      for (const colour of HOUSE) expect(out).toContain(colour);
      expect(out).not.toContain("data-animal");
    }
  });
});

describe("a resting manager in the workspace list", () => {
  const row = (state: WorkView) => html(<RowMeta who={{ animal: "lena", name: "lena" }} state={state} mark={null} words="" at={null} />);
  test("an idle, sleeping or stopped chat rests, as on the Team page", () => {
    for (const state of [view("idle", "ready"), view("paused", "asleep"), view("paused", "stopped")]) expect(row(state)).toContain('data-m="asleep"');
    expect(row(view("working", "turn"))).toContain('data-m="working"');
  });
  test("is dimmed lighter than before", async () => {
    const css = await Bun.file(new URL("../src/web/managers/manager.face.css", import.meta.url)).text();
    expect(css).toContain('[data-m="asleep"] .mg-all { opacity: 0.75; }');
  });
});

describe("thinking", () => {
  const inFace = (size: number, manager: boolean) => html(<ActFace act="think" size={size}><AgentAvatar role={manager ? "manager" : "coder"} manager={manager} size={size} /></ActFace>);
  test("wears the three dots on managers and agents", () => {
    expect(inFace(40, true)).toContain('data-manager="disc"');
    expect(inFace(32, false)).toContain('data-person="now"');
    for (const out of [inFace(40, true), inFace(32, false)]) expect(out.match(/class="act-dot"/g)).toHaveLength(3);
  });
  test("no other state gains a badge on a manager", () => {
    for (const act of ["asleep", "done", "you", "failed"] as const) expect(html(<ActFace act={act} size={40}><i /></ActFace>)).toContain('data-manager="none"');
  });
});
