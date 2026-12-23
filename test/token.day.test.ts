import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withChatWindow } from "../src/gateway/gateway.env.ts";
import { tidyTaskLists } from "../src/host/task.list.tidy.ts";
import { DEFAULT_PRICING, requestCost } from "../src/ingest/pricing.service.ts";
import { sizeResult, STOP_TOKENS } from "../src/policy/worker.size.ts";
import { judge, type Call } from "../src/supervise/token.watch.ts";

// A made-up day, replayed through the settings and rules the app really uses: it fails when a change makes such a day dear again.

const MANAGER_CALLS = 300;
/** Every tenth call comes after a ten-minute pause. */
const PAUSE_EVERY = 10;
const TASKS = 400;
const TASK_TOKENS = 30;
const GROWTH = 3_000;
const OUTPUT = 1_000;
const START = 30_000;
const HELPER_CALLS = 80;
const HELPER_GROWTH = 5_000;
const MODEL = "claude-opus-5";
const HELPER_MODEL = "claude-sonnet-5-5";
/** Ceiling: every manager call at a full 200k window (read $0.10, write $0.03, answer $0.025) plus $4 for a helper stopped at 250k = $50.50. */
const CEILING_USD = MANAGER_CALLS * (200_000 * 0.5 + GROWTH * 10 + OUTPUT * 25) / 1e6 + 4;

let dir: string;
let claude: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "token-day-"));
  claude = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
});
afterEach(() => {
  if (claude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = claude;
  rmSync(dir, { recursive: true, force: true });
});

/** 400 finished tasks and one open one, tidied as the host does it; returns how many are still sent with a call. */
async function tasksLeft(tidy: boolean): Promise<number> {
  const list = join(dir, "tasks", "day");
  mkdirSync(list, { recursive: true });
  const long = new Date(Date.now() - 24 * 3_600_000);
  for (let n = 1; n <= TASKS + 1; n++) {
    const path = join(list, `${n}.json`);
    writeFileSync(path, JSON.stringify({ status: n <= TASKS ? "completed" : "pending" }));
    utimesSync(path, long, long);
  }
  if (tidy) await tidyTaskLists(["day"], (line) => { throw new Error(line); });
  return readdirSync(list).length;
}

const cost = (model: string, read: number, write5m: number, write1h: number) =>
  requestCost({ input: 0, cache_read: read, cache_5m: write5m, cache_1h: write1h, output: OUTPUT, web_search: 0, speed: null, geo: null }, DEFAULT_PRICING[model])!;

/** One day; `limited` false is the day before the limits: the model's own 1M window, a five-minute cache, no tidying, no size stop. */
async function replay(limited: boolean): Promise<{ usd: number; calls: Call[] }> {
  const env = limited ? withChatWindow({}, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000" }, dir, (line) => { throw new Error(line); }) : {};
  const window = Number(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? 1_000_000);
  const hourCache = env.CLAUDE_CODE_PROMPT_CACHE_TTL === "1h";
  const listTokens = (await tasksLeft(limited)) * TASK_TOKENS;
  const calls: Call[] = [];
  let usd = 0;
  let context = START;
  const add = (model: string, chat: string, read: number, write: number, price: number) => {
    usd += price;
    calls.push({ chat, helper: chat !== "manager", ts: calls.length, model, context: read + write, cacheRead: read, cacheWrite: write, cost: price });
  };
  for (let i = 0; i < MANAGER_CALLS; i++) {
    const grown = GROWTH + listTokens;
    if (context + grown > window) context = START; // condensed
    const cold = !hourCache && i % PAUSE_EVERY === 0;
    const read = cold ? 0 : context;
    const write = cold ? context + grown : grown;
    add(MODEL, "manager", read, write, cost(MODEL, read, hourCache ? 0 : write, hourCache ? write : 0));
    context += grown;
  }
  for (let i = 0; i < HELPER_CALLS; i++) {
    const size = START + i * HELPER_GROWTH;
    add(HELPER_MODEL, "helper", size, HELPER_GROWTH, cost(HELPER_MODEL, size, HELPER_GROWTH, 0));
    if (limited && sizeResult({ tool_name: "Read", tool_input: {} }, size)) {
      expect(size).toBeGreaterThan(STOP_TOKENS);
      break;
    }
  }
  return { usd, calls };
}

test("the made-up day stays under the ceiling, and without the limits it would not", async () => {
  const day = await replay(true);
  expect(day.usd).toBeLessThan(CEILING_USD);
  expect(judge(day.calls.filter((c) => !c.helper), [])).toBeNull();

  rmSync(join(dir, "tasks"), { recursive: true, force: true });
  const before = await replay(false);
  expect(before.usd).toBeGreaterThan(CEILING_USD);
  expect(judge(before.calls.filter((c) => !c.helper), [])?.cause).toBeDefined();
});
