import { describe, expect, test } from "bun:test";
import { HostDownError } from "../src/host/host.client.ts";
import { nodeTasks } from "../src/nodes/nodes.managers.ts";
import { emptyCounts, type TaskDigest } from "../src/tasks/tasks.types.ts";

describe("nodeTasks", () => {
  const digest: TaskDigest = { at: 1, counts: emptyCounts(), open: [] };
  test("returns the host's digest", async () => {
    expect(await nodeTasks(async () => digest)).toBe(digest);
  });
  test("null when the host is down, and null (not a throw) for any other failure", async () => {
    expect(await nodeTasks(async () => { throw new HostDownError("down"); })).toBeNull();
    expect(await nodeTasks(async () => { throw new Error("unknown verb tasks.digest"); })).toBeNull();
  });
});
