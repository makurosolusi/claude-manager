import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { WorkerRow } from "../src/web/components/manager.session.worker.row.tsx";
import { isEscalated, timeTone, verifyChip } from "../src/web/components/worker.watch.badge.tsx";

// test-only fixtures
const w = (over: Partial<WorkerView> = {}): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "wkr-ui", description: "Build the rail", status: "running", by: null,
  startedAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastTool: "Edit", unsafe: false, transcriptPath: null, ...over,
});
const row = (over: Partial<WorkerView> = {}) =>
  renderToStaticMarkup(createElement("ul", null, createElement(WorkerRow, { worker: w(over), readOnly: true, busy: false, onAct: () => {} })));

describe("supervision tones", () => {
  test("elapsed is neutral until over, amber over expected, red over twice", () => {
    expect([timeTone(5, 10), timeTone(10, 10), timeTone(11, 10), timeTone(20, 10), timeTone(21, 10), timeTone(5, 0)]).toEqual(["neutral", "neutral", "warning", "warning", "danger", "neutral"]);
  });

  test("the verify chip reads ok, needs or contradicted from the label line", () => {
    expect(verifyChip("[verify r-1a2b3c4d] verified 3/3 claims").text).toBe("ok");
    expect(verifyChip("[verify r-1a2b3c4d] needs: tests not run").text).toBe("needs");
    expect(verifyChip("[verify r-1a2b3c4d] unchecked").text).toBe("needs");
    expect(verifyChip("[verify r-1a2b3c4d] contradicted: tests failed 2").tone).toBe("danger");
  });

  test("an alert that names the owner counts as escalated", () => {
    expect([isEscalated("polling the same command; owner notified"), isEscalated("no progress for 12 min")]).toEqual([true, false]);
  });
});

describe("worker row supervision", () => {
  test("a running worker shows elapsed / expected in amber, then red", () => {
    expect(row({ elapsedMin: 12, expectedMin: 10 })).toMatch(/12 \/ 10 min/);
    expect(row({ elapsedMin: 12, expectedMin: 10 })).toContain("tone-warning");
    expect(row({ elapsedMin: 25, expectedMin: 10 })).toContain("tone-danger");
    expect(row({ elapsedMin: 4, expectedMin: 10 })).not.toContain("tone-warning-border");
  });

  test("the alert text, the owner badge and who it waits on", () => {
    const html = row({ alert: "polling: same command 6 times", waitsOn: "reviewer" });
    expect(html).toContain("polling: same command 6 times");
    expect(html).toContain("waits on reviewer");
    expect(html).not.toContain(">owner<");
    expect(row({ alert: "hung 20 min; owner notified" })).toContain(">owner<");
  });

  test("the verify chip shows on a running and on a finished worker, with the label as its title; supervision hides once it ended", () => {
    const label = "[verify r-1a2b3c4d] needs: tests not run";
    expect(row({ verify: label })).toContain(">needs<");
    expect(row({ verify: label })).toContain(`title="${label}"`);
    const done = row({ status: "completed", verify: "[verify r-1a2b3c4d] verified 2/2", alert: "old alert", waitsOn: "x", elapsedMin: 30, expectedMin: 10 });
    expect(done).toContain(">ok<");
    expect(done).not.toContain("old alert");
    expect(done).not.toContain("waits on");
    expect(done).not.toContain("30 / 10");
  });

  test("a worker with no supervision fields renders no extra badges", () => {
    const html = row();
    for (const t of [" min</", "waits on", ">ok<", ">needs<"]) expect(html).not.toContain(t);
  });
});
