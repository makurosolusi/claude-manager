import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { placesOf } from "../src/feedback/feedback.owner.ts";
import { projectKey } from "../src/feedback/feedback.project.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const folder = (name: string) => {
  const dir = join(mkdtempSync(join(tmpdir(), "cm-fb-own-")), name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const mgr = (id: string, cwd: string, over: Partial<ManagerRecord> = {}) =>
  ({ id, cwd, pinned: false, status: "waiting", createdAt: "2026-12-01T00:00:00Z", ...over }) as ManagerRecord;

test("a key maps to its folder name and the best manager: pinned, then running, then newest", () => {
  const cwd = folder("shop");
  const key = projectKey(cwd);
  saveState({ version: 1, pins: {}, managers: [
    mgr("old", cwd, { createdAt: "2026-12-01T00:00:00Z" }), mgr("new", cwd, { createdAt: "2026-12-05T00:00:00Z", name: "Shop lead" }),
    mgr("gone", cwd, { status: "exited", createdAt: "2026-12-09T00:00:00Z" }),
  ] });
  expect(placesOf([key, "other-000000"])).toEqual({ [key]: { folder: "shop", managerId: "new", managerName: "Shop lead" } });
  saveState({ version: 1, pins: {}, managers: [mgr("new", cwd, { createdAt: "2026-12-05T00:00:00Z" }), mgr("pin", cwd, { pinned: true, status: "exited" })] });
  expect(placesOf([key])[key]!.managerId).toBe("pin");
});

test("a known folder with no manager has null manager fields and never a path", () => {
  const cwd = folder("lonely");
  saveState({ version: 1, pins: {}, managers: [mgr("x", cwd)] });
  const key = projectKey(cwd);
  saveState({ version: 1, pins: {}, managers: [] });
  expect(placesOf([key])).toEqual({});
  saveState({ version: 1, pins: {}, managers: [mgr("x", cwd, { status: "exited" })] });
  const place = placesOf([key])[key]!;
  expect(place.folder).toBe("lonely");
  expect(JSON.stringify(place)).not.toContain(cwd);
});
