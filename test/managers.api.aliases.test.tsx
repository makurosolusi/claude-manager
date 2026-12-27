import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Approvals } from "../src/host/approvals.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { TeamPanel } from "../src/web/components/manager.team.tsx";
import { HANDLERS, ID, call, record, req, useManagersApi } from "./managers.api.fixture.ts";
import { projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A manager's own face and former name, from the host's record to the page.
const home = useTempHome();
useManagersApi();
const list = HANDLERS.list;
afterEach(async () => {
  HANDLERS.list = list;
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

/** The row GET /api/managers returns for a record of a real registry behind the host socket. */
async function rowOf(over: Partial<ManagerRecord>): Promise<ManagerRow> {
  const s = setup({ state: { version: 1, managers: [record({ cwd: projectIn(home.home), status: "suspended", ...over })], pins: {} } });
  HANDLERS.list = buildHandlers({ registry: s.reg, approvals: new Approvals({ timeoutMin: 0 }), subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => [] }).list;
  return ((await call(req("GET", "/api/managers"))).body.managers as ManagerRow[]).find((m) => m.id === ID)!;
}
const panel = (m: ManagerRow) => renderToStaticMarkup(<TeamPanel manager={m} workers={[]} workerViews={[]} tools={{}} readOnly />);
const noop = () => {};
const header = (animal: string | undefined) => renderToStaticMarkup(<SessionHeader
  manager={{ id: "m1", cwd: "/a/b", mode: "chat", status: "working", pinned: false, agent: "manager", ...(animal ? { animal } : {}) } as ManagerRecord}
  costUsd={0} running={false} readOnly busy={null} onInterrupt={noop} onStop={noop} onPin={noop} onResume={noop} onRename={noop} onForget={noop} onMode={noop} />);

describe("former names", () => {
  test("the list's row carries them and the team panel shows the newest", async () => {
    const row = await rowOf({ callName: "Lena", animal: "lena", aliases: ["whale"] });
    expect(row.aliases).toEqual(["whale"]);
    expect(panel(row)).toContain("Formerly Whale");
  });
  test("a manager without any has no such line", async () => {
    const row = await rowOf({ callName: "Lena", animal: "lena" });
    expect(row.aliases).toBeUndefined();
    expect(panel(row)).not.toContain("data-slot=\"formerly\"");
  });
});

describe("the chat header's face", () => {
  test("a working person is drawn at 44 px with the laptop", () => {
    const out = header("lena");
    expect(out).toContain('data-animal="lena"');
    expect(out).toContain('width="44"');
    expect(out).toContain('data-m="working"');
    expect(out).toContain('class="mg-lamp"');
  });
  test("an animal is drawn as its emoji", () => {
    expect(header("fox")).toContain('data-animal="fox"');
    expect(header("fox")).toContain("🦊");
  });
  test("without one the role's face stays", () => {
    expect(header(undefined)).not.toContain("data-animal");
    expect(header(undefined)).toContain("act-face");
  });
});
