import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { continueAs, runHealthAction } from "../src/web/lib/health.action.ts";
import { shouldAutoStart, startHostThen } from "../src/web/lib/host.autostart.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

const noop = () => {};
const down = new ManagersApiError("GET", "/api/managers", 503, "host is not running", true);
const base = { hostDown: true, canWrite: true, autoTried: false };

describe("host auto-start gating", () => {
  test("no managers known, then a 503: no start", () => {
    expect(shouldAutoStart({ ...base, managerCount: 0 })).toBe(false);
  });

  test("a manager was listed, then a 503: start once", () => {
    expect(shouldAutoStart({ ...base, managerCount: 1 })).toBe(true);
    expect(shouldAutoStart({ ...base, managerCount: 1, autoTried: true })).toBe(false);
    expect(shouldAutoStart({ ...base, managerCount: 1, canWrite: false })).toBe(false);
  });

  test("an explicit click starts the host first and only then runs the action", async () => {
    const order: string[] = [];
    await startHostThen(true, async () => (order.push("start"), true), () => order.push("action"));
    expect(order).toEqual(["start", "action"]);
    await startHostThen(false, async () => (order.push("never"), true), () => order.push("direct"));
    expect(order).toEqual(["start", "action", "direct"]);
    await startHostThen(true, async () => false, () => order.push("not-run"));
    expect(order).not.toContain("not-run");
  });

  test("an idle down host shows the empty state with New manager, not the Start host panel", () => {
    const live = { data: undefined, error: down, loading: false, connected: true, summaries: {}, health: {}, reload: noop };
    const props: ManagersViewState = {
      live, approvals: [], requests: [], deviceNames: {}, canWrite: true, readOnly: false, hostBusy: false, busyId: null, otherFail: null,
      onStartHost: noop, onNew: noop, onDevices: noop, onContinue: noop, onAnswered: noop,
    };
    const idle = renderToStaticMarkup(createElement(ManagersView, { ...props, idle: true }));
    expect(idle).toContain("No managers yet");
    expect(idle).not.toContain("Start host");
    expect(renderToStaticMarkup(createElement(ManagersView, props))).toContain("Start host");
  });
});

describe("health strip actions", () => {
  test("continue calls continueSession with the fork mode and yields the new id", async () => {
    const calls: unknown[][] = [];
    const call = (async (...a: unknown[]) => (calls.push(a), { id: "new-id" })) as never;
    let got: unknown[] = [];
    const handled = runHealthAction({ verb: "continue", args: { sessionId: "s1", mode: "fork" } }, {
      recover: () => { throw new Error("not a recover"); },
      continueFrom: (...a) => { got = a; },
      checkpoint: noop,
    });
    expect(handled).toBe(true);
    expect(got).toEqual(["s1", "fork"]);
    expect(await continueAs("s1", "fork", call)).toBe("new-id");
    expect(calls).toEqual([["s1", "fork"]]);
  });

  test("recover still goes to recover, an unknown verb is unhandled", () => {
    let how: unknown;
    expect(runHealthAction({ verb: "recover", args: { how: "resume", note: true } }, { recover: (h) => { how = h; }, continueFrom: noop, checkpoint: noop })).toBe(true);
    expect(how).toBe("resume");
    expect(runHealthAction({ verb: "later", args: {} }, { recover: noop, continueFrom: noop, checkpoint: noop })).toBe(false);
  });
});
