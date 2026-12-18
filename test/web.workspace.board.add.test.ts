import { describe, expect, test } from "bun:test";
import { edgeScrollSpeed, pickerCandidates, EDGE_MAX_SPEED } from "../src/web/lib/workspace.board.ts";
import type { ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";

const node = (name: string, group: string | null = null): ProjectNode =>
  ({ root: { id: `/p/${name}`, name, path_display: `~/p/${name}` }, group, pinned: false, chats: [], at: null }) as unknown as ProjectNode;

describe("pickerCandidates", () => {
  const all = [node("alpha", "a"), node("beta", "b"), node("gamma"), node("alps", "a")];
  test("leaves out projects already in the tag, keeps order", () => {
    expect(pickerCandidates(all, "a").map((p) => p.root.name)).toEqual(["beta", "gamma"]);
    expect(pickerCandidates(all, "zzz")).toHaveLength(4);
  });
  test("search filters the rest, case-insensitive", () => {
    expect(pickerCandidates(all, "b", "AMM").map((p) => p.root.name)).toEqual(["gamma"]);
    expect(pickerCandidates(all, "a", "alp")).toEqual([]);
    expect(pickerCandidates(all, "b", "nothing")).toEqual([]);
  });
});

describe("edgeScrollSpeed", () => {
  test("zero away from the edges", () => {
    expect(edgeScrollSpeed(500, 0, 1000)).toBe(0);
    expect(edgeScrollSpeed(48, 0, 1000)).toBe(0);
    expect(edgeScrollSpeed(952, 0, 1000)).toBe(0);
  });
  test("left edge scrolls back, right edge forward", () => {
    expect(edgeScrollSpeed(10, 0, 1000)).toBeLessThan(0);
    expect(edgeScrollSpeed(990, 0, 1000)).toBeGreaterThan(0);
  });
  test("faster the closer to the edge, capped at the max", () => {
    expect(Math.abs(edgeScrollSpeed(4, 0, 1000))).toBeGreaterThan(Math.abs(edgeScrollSpeed(30, 0, 1000)));
    expect(edgeScrollSpeed(-20, 0, 1000)).toBe(-EDGE_MAX_SPEED);
    expect(edgeScrollSpeed(1100, 0, 1000)).toBe(EDGE_MAX_SPEED);
  });
  test("offsets by the scroller's left and ignores a scroller too narrow for two zones", () => {
    expect(edgeScrollSpeed(110, 100, 1100)).toBeLessThan(0);
    expect(edgeScrollSpeed(50, 0, 90)).toBe(0);
  });
});
