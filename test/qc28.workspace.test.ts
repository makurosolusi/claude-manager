// QC 28 (T-1053): what a tester found while using the workspace page as the owner. The assertions are the behaviour the owner expects.
import { expect, test } from "bun:test";
import { budgetStateOf } from "../src/commands/dashboard.budget.tick.ts";
import { smartSettings } from "../src/config/config.smart.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markForgotten } from "../src/host/host.forgotten.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

// Seen on the page: "today $4.66" turned into "today $2.97" the moment "Go on in a new chat" archived the old one. Archiving removes
// the chat from host/state.json, and today's total (and so the daily limit) only sums the chats listed there.
// Known bug, kept as todo: `bun test --todo test/qc28.workspace.test.ts` shows it failing (received 0).
test.todo("money spent today stays counted after its chat is archived", () => {
  const now = new Date();
  const db = openDb(`${home.app}/data.db`);
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES ('m1', 'archived-chat', NULL, ?, 'claude-opus-5-6', 1, 0, 0, 0, 1, 0, 0, 1.5, 1, 0)`,
    [now.toISOString()],
  );
  markForgotten("archived-chat", now); // what Archive leaves behind
  expect(budgetStateOf(db, smartSettings({}).settings, now).spentTodayUsd).toBe(1.5);
});
