import { expect, test } from "bun:test";
import { connLabel, errorLine, managerStatus } from "../src/web/lib/managers.status.ts";

// test-only fixtures
const base = { status: "waiting" as const, exit: null, lastEventAt: "2026-12-12T10:00:00Z", createdAt: "2026-12-12T09:00:00Z" };
const err = { class: "auth" as const, message: "The token was rejected", at: "2026-12-12T10:05:00Z" };
const NOW = Date.parse("2026-12-12T10:10:00Z");

test("a manager whose last turn failed shows error/auth, not Idle or Waiting", () => {
  const s = managerStatus({ ...base, lastTurnOk: false, lastError: err } as never, NOW);
  expect(s).toMatchObject({ key: "stuck", label: "Sign-in failed", tone: "danger" });
  expect(s.reason).toContain("The token was rejected");
  expect(managerStatus({ ...base, lastTurnOk: false, lastError: { ...err, class: "rate_limit" } } as never, NOW).label).toBe("Turn failed");
  expect(managerStatus({ ...base, lastTurnOk: true } as never, NOW).label).toBe("Idle");
});

test("while the host switches and reruns it says Switching connection", () => {
  expect(managerStatus({ ...base, status: "working", lastTurnOk: false, lastError: { ...err, retrying: true } } as never, NOW)).toMatchObject({ key: "working", label: "Switching connection…" });
});

test("error line and connection label carry names and fingerprints, never a token", () => {
  expect(errorLine(err)).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)? · Sign-in failed: The token was rejected$/);
  expect(connLabel({ id: "a", name: "Proxy A", fp: "…7890·1a2b3c4d", source: "list", at: "x" })).toBe("Proxy A …7890·1a2b3c4d");
  expect(connLabel({ id: null, name: null, fp: null, source: "login", at: "x" })).toBeNull();
  expect(connLabel(undefined)).toBeNull();
});

import { restartText, runHealthAction } from "../src/web/lib/health.action.ts";

test("the connection restart health action calls its handler and reports each outcome", () => {
  let n = 0;
  const h = { recover: () => {}, continueFrom: () => {}, checkpoint: () => {}, restartConnection: () => { n++; } };
  expect(runHealthAction({ verb: "connection.restart", args: {} }, h)).toBe(true);
  expect(n).toBe(1);
  expect(restartText("restarted")).toContain("Restarted");
  expect(restartText("pending")).toContain("as soon as its turn ends");
  expect(restartText("none")).toContain("Nothing to restart");
});

test("a manager waiting for a usable connection says so, with the resume time or where to fix it", () => {
  const ex = { status: "exited" as const, exit: { reason: "connection" as const, at: "2026-12-12T10:00:00Z" }, lastEventAt: null, createdAt: "2026-12-12T09:00:00Z" };
  expect(managerStatus(ex as never, NOW)).toMatchObject({ key: "paused", label: "Waiting — no usable connection", tone: "warning" });
  expect(managerStatus(ex as never, NOW).reason).toContain("Connections");
  expect(managerStatus({ ...ex, resumeAt: "2026-12-12T10:20:00Z" } as never, NOW).reason).toStartWith("resuming in");
});
