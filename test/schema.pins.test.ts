import { expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../src/db/db.schema.ts";
import { NODES_SCHEMA_VERSION } from "../src/nodes/nodes.db.ts";
import { LAYOUT as PEOPLE_LAYOUT } from "../src/people/people.schema.ts";
import { TASKS_SCHEMA_VERSION } from "../src/tasks/tasks.db.ts";
import { TELEGRAM_SCHEMA_VERSION } from "../src/telegram/telegram.db.ts";
import { HISTORY_MIGRATIONS } from "../src/telegram/telegram.history.ts";

// The schema numbers of the last release. Going back to it is only possible while they stay: an older program refuses a
// database with a higher number.
const PINS: [database: string, now: number, released: number][] = [
  ["data.db", SCHEMA_VERSION, 9],
  ["tasks.db", TASKS_SCHEMA_VERSION, 2],
  ["nodes.db", NODES_SCHEMA_VERSION, 3],
  ["telegram.db", TELEGRAM_SCHEMA_VERSION, 1],
  ["history.db", HISTORY_MIGRATIONS.length, 1],
  ["chat.db (people)", PEOPLE_LAYOUT, 1],
];

test.each(PINS)("%s keeps the schema number of the last release", (database, now, released) => {
  const message = `${database}: raising this number needs a copy of the file taken before the change (VACUUM INTO), used when going back, see docs/plans/update-dialog-rollback-t2416.md (rule 2). Changing the number here alone is not enough.`;
  expect(now, message).toBe(released);
});
