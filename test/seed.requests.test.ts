import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { seedRequests } from "../scripts/seed.requests.ts";
import { blobPath } from "../src/attachments/attachments.store.ts";
import { requestDetail } from "../src/board/requests.host.ts";
import { spentWays } from "../src/rethink/rethink.spent.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only

test("the seeded requests come with their pictures, the deleted one too, and their rough text", () => {
  const ids = seedRequests(join(home.home, "work", "a-project"), NOW);
  const db = openTasksDb();
  const messages = (id: number) => requestDetail(db, () => null, id, NOW).messages;

  const [one] = messages(ids.one);
  expect(one!.text).toContain("[Gambar 1]");
  expect(one!.images).toHaveLength(1);
  expect([...readFileSync(blobPath(one!.images![0]!.key!)).subarray(1, 4)]).toEqual([...Buffer.from("PNG")]);

  const three = messages(ids.three)[0]!.images!;
  expect(three.map((i) => i.idx)).toEqual([0, 1, 2]);
  expect(three.map((i) => !!i.deleted)).toEqual([false, true, false]);
  expect(three.every((i) => i.key)).toBe(true);

  const long = messages(ids.long)[0]!.text;
  expect(long.length).toBeGreaterThanOrEqual(600);
  expect(long).toBe(long.toLowerCase());
  expect(long).not.toContain("\n");
  expect(messages(ids.merged).length).toBeGreaterThanOrEqual(6);
  expect(messages(ids.path)[0]!.text).toMatch(/\/\S{150,}/);

  const [first, second] = messages(ids.thought);
  expect(first!.images).toHaveLength(1);
  expect(second!.text).toBe(long);
  const note = requestDetail(db, () => null, ids.thought, NOW).rethink!.notes[0]!;
  expect(note.ways.map((w) => [w.state, w.unusual])).toEqual([["failed", false], ["failed", false], ["open", true]]);
  expect(spentWays(note, 0)).toBe("new");
  db.close();
});
