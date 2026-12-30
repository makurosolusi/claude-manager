import { describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SPEECH_USAGE_PATH, speechUsageModule } from "../src/server/speech.usage.api.ts";
import { appendUsage, lastRow, readUsage, summariseUsage, usagePath, USAGE_PRUNE_BYTES } from "../src/speech/speech.usage.ts";
import type { SpeechUsage, UsageRow } from "../src/speech/speech.types.ts";
import { SpeechUsagePanel } from "../src/web/components/speech.usage.tsx";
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

  test("an append past the size limit prunes by itself and keeps 90 days", async () => {
    await appendUsage(row(0));
    const old = `${JSON.stringify(row(100))}\n`;
    writeFileSync(usagePath(), old.repeat(Math.ceil(USAGE_PRUNE_BYTES / old.length) + 1) + [row(89), row(1)].map((r) => `${JSON.stringify(r)}\n`).join(""));
    await appendUsage(row(0), usagePath(), NOW);
    expect(await readUsage(0)).toEqual([row(89), row(1), row(0)]);
    expect(statSync(usagePath()).mode & 0o777).toBe(0o600);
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
  test("a file with rows of services that are gone next to this computer's: the Usage page names and counts them all, Groq in the total only", async () => {
    await appendUsage(row(0)); // makes the folder
    writeFileSync(usagePath(), [
      { ...row(3, { id: "openrouter", usd: 0.25, seconds: 60 }), print: "abc", countedUsd: 0.3 }, // fields of older versions
      row(3, { id: "server", role: "speak", chars: 40, seconds: undefined, usd: null }), row(2, { id: "groq", usd: 0.05 }), row(2, { id: "openai", role: "live", seconds: 30, usd: 0.1 }),
      row(1, { id: "local", usd: 0, seconds: 7 }), row(0, { id: "local", role: "live", usd: 0, seconds: 9 }),
    ].map((r) => `${JSON.stringify(r)}\n`).join(""));
    const url = `http://127.0.0.1:5757${SPEECH_USAGE_PATH}?since=${new Date(NOW - 10 * DAY).toISOString()}`;
    const res = (await speechUsageModule.read!(null as never, new URL(url), new Request(url), null as never, 5757))!;
    expect(res.status).toBe(200);
    const s = (await res.json()) as SpeechUsage;
    const none = { n: 0, chars: 0 };
    expect(s.providers).toEqual([
      { id: "local", name: "This computer", listen: { n: 1, seconds: 7 }, speak: none, usd: 0, unpriced: 0, fallbacks: 0 },
      { id: "openai", name: "OpenAI", listen: { n: 0, seconds: 0 }, speak: none, usd: 0.1, unpriced: 0, fallbacks: 0 },
      { id: "openrouter", name: "OpenRouter", listen: { n: 1, seconds: 60 }, speak: none, usd: 0.25, unpriced: 0, fallbacks: 0 },
      { id: "server", name: "Custom", listen: { n: 0, seconds: 0 }, speak: { n: 1, chars: 40 }, usd: 0, unpriced: 1, fallbacks: 0 },
    ]);
    expect(s.totalUsd).toBeCloseTo(0.4, 10);
    const html = renderToStaticMarkup(createElement(SpeechUsagePanel, { data: s }));
    for (const shown of ["This computer", "OpenRouter", "$0.40 total"]) expect(html).toContain(shown);
  });
  test("lastRow picks the newest of a provider and role", () => {
    const rows = [row(2), row(1, { ok: false }), row(0, { role: "speak" })];
    expect(lastRow(rows, "openai", "listen")).toBe(rows[1]!);
  });
});
