import { expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { isFirstRun, targetNames } from "../src/web/lib/home.draft.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

// test-only fixtures
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});

test("first run: only a host that is down, not stopped by the owner, with no manager known", () => {
  const down = (byOwner = false) => new ManagersApiError("GET", "/api/managers", 503, "down", true, byOwner);
  expect(isFirstRun(undefined, down(), {})).toBe(true);
  expect(isFirstRun(undefined, down(true), {})).toBe(false);
  expect(isFirstRun(undefined, down(), undefined)).toBe(false);
  expect(isFirstRun(undefined, down(), { a: 1 })).toBe(false);
  expect(isFirstRun({ managers: [rec("a")], others: [], max: 3 }, down(), {})).toBe(false);
  expect(isFirstRun(undefined, undefined, {})).toBe(false);
});

test("two managers with one name are told apart", () => {
  expect(targetNames([rec("abcd-1", { cwd: "/w/app" }), rec("efgh-2", { cwd: "/x/app" }), rec("c", { name: "Night" })])).toEqual({ "abcd-1": "app (abcd)", "efgh-2": "app (efgh)", c: "Night" });
});
