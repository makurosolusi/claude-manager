import { expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAsks, recordAsk } from "../src/feedback/feedback.links.ts";
import { feedbackDir } from "../src/feedback/feedback.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const file = () => join(feedbackDir(), "links.json");

test("a missing or broken file reads as none", () => {
  expect(readAsks()).toEqual({});
  mkdirSync(feedbackDir(), { recursive: true });
  writeFileSync(file(), "{not json");
  expect(readAsks()).toEqual({});
  writeFileSync(file(), JSON.stringify({ 3: { managerId: 4 }, x: { managerId: "m", uuid: "u", at: 1 }, 5: { managerId: "m", uuid: "u", at: 2 } }));
  expect(readAsks()).toEqual({ 5: { managerId: "m", uuid: "u", at: 2 } });
});

test("recordAsk stores the link in a 0600 file, replaces an older ask and leaves no tmp file", () => {
  recordAsk(12, "mgr-a", "uuid-1", 100);
  recordAsk(13, "mgr-b", "uuid-2", 200);
  recordAsk(12, "mgr-c", "uuid-3", 300);
  expect(readAsks()).toEqual({ 12: { managerId: "mgr-c", uuid: "uuid-3", at: 300 }, 13: { managerId: "mgr-b", uuid: "uuid-2", at: 200 } });
  expect(statSync(file()).mode & 0o777).toBe(0o600);
  expect(new Bun.Glob("*.tmp").scanSync(feedbackDir()).next().done).toBe(true);
});

test("only the newest 500 links are kept", () => {
  for (let i = 1; i <= 505; i++) recordAsk(i, "m", `u${i}`, i);
  const asks = readAsks();
  expect(Object.keys(asks)).toHaveLength(500);
  expect(asks[1]).toBeUndefined();
  expect(asks[6]).toBeDefined();
  expect(asks[505]!.uuid).toBe("u505");
});
