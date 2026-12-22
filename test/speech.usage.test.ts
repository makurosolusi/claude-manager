import { describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { appendUsage, lastRow, pruneUsage, readUsage, summariseUsage, usagePath, USAGE_PRUNE_BYTES } from "../src/speech/speech.usage.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 21);
const row = (daysAgo: number, o: Partial<UsageRow> = {}): UsageRow => ({ at: new Date(NOW - daysAgo * DAY).toISOString(), id: "openai", role: "listen", ok: true, seconds: 10, usd: 0.001, ...o });

describe("ledger", () => {
  test("appends rows to a 0600 file under appDir/speech and reads them since a time", async () => {
    await appendUsage(row(2));
    await appendUsage(row(0, { id: "openrouter", fallback: true }));
    expect(usagePath()).toContain("/speech/usage.jsonl");
    expect(statSync(usagePath()).mode & 0o777).toBe(0o600);
    expect((await readUsage(NOW - DAY)).map((r) => r.id)).toEqual(["openrouter"]);
    expect(await readUsage(0)).toHaveLength(2);
  });

  test("a missing file reads as empty; a broken line is skipped", async () => {
    expect(await readUsage(0)).toEqual([]);
    await appendUsage(row(0));
    writeFileSync(usagePath(), `${JSON.stringify(row(1))}\n{"at":\n${JSON.stringify(row(0))}\n`);
    expect(await readUsage(0)).toHaveLength(2);
  });

  test("pruning keeps 90 days", async () => {
    await appendUsage(row(100));
    await appendUsage(row(89));
    await appendUsage(row(1));
    expect(await pruneUsage(NOW)).toBe(1);
    expect((await readUsage(0)).map((r) => r.at)).toEqual([row(89).at, row(1).at]);
    expect(statSync(usagePath()).mode & 0o777).toBe(0o600);
  });

  test("an append past the size limit prunes old rows by itself", async () => {
    await appendUsage(row(0));
    const old = `${JSON.stringify(row(200))}\n`;
    writeFileSync(usagePath(), old.repeat(Math.ceil(USAGE_PRUNE_BYTES / old.length) + 1));
    await appendUsage(row(0), usagePath(), NOW);
    expect(await readUsage(0)).toEqual([row(0)]);
  });
});

describe("summary", () => {
  test("totals per provider: calls, seconds, characters, cost, unpriced and fallbacks; failures count nothing", () => {
    const s = summariseUsage([
      row(0), row(0, { seconds: 5, usd: 0.002 }), row(0, { ok: false, cls: "rate", usd: null }),
      row(0, { id: "openrouter", role: "speak", chars: 120, seconds: undefined, usd: null, fallback: true }),
    ]);
    expect(s.providers).toEqual([
      { id: "openai", name: "OpenAI", listen: { n: 2, seconds: 15 }, speak: { n: 0, chars: 0 }, usd: 0.003, unpriced: 0, fallbacks: 0 },
      { id: "openrouter", name: "OpenRouter", listen: { n: 0, seconds: 0 }, speak: { n: 1, chars: 120 }, usd: 0, unpriced: 1, fallbacks: 1 },
    ]);
    expect(s.totalUsd).toBe(0.003);
  });
  test("lastRow picks the newest of a provider and role", () => {
    const rows = [row(2), row(1, { ok: false }), row(0, { role: "speak" })];
    expect(lastRow(rows, "openai", "listen")).toBe(rows[1]!);
  });
});
