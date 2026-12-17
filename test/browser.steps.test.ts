import { appendFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { appendLedger, LEDGER_FILE, type LedgerRow } from "../src/browser/browser.ledger.ts";
import { historySessionDir } from "../src/browser/browser.paths.ts";
import { sessionTimeline } from "../src/browser/browser.history.ts";
import { BSTEP_MAX_ROWS, createStepTail } from "../src/server/browser.steps.ts";
import { useTempHome } from "./test.home.ts";

// The ledger tail: only the new bytes are read, a half-written last line waits, a replaced file starts over.

useTempHome();
const ID = "b-aaaa-1";
const T0 = 1_700_000_000_000; // test-only
const row = (i: number, over: Partial<LedgerRow> = {}): LedgerRow => ({ ts: T0 + i, session: ID, agent: "a", profile: "p", target: "x.test", verb: "click", decision: "allow", result: "ok", ...over });
const file = () => join(historySessionDir(ID), LEDGER_FILE);

test("the first read gives the signals of what is there and no rows; later reads give only the new rows, numbered", () => {
  appendLedger(row(0, { net: 1 }));
  appendLedger(row(1));
  const tail = createStepTail();
  const first = tail.poll(ID);
  expect(first.step).toBeNull();
  expect(first.signals).toMatchObject({ steps: 2, net: 1 });
  appendLedger(row(2, { pageErr: 1 }));
  const next = tail.poll(ID);
  expect(next.step).toMatchObject({ from: 2, rows: [{ n: 2, pageErr: 1 }] });
  expect(next.signals.pageErr).toBe(1);
  expect(tail.poll(ID).step).toBeNull();
});

test("a session with no ledger yet reads as nothing, then as its rows", () => {
  const tail = createStepTail();
  expect(tail.poll(ID)).toMatchObject({ step: null, signals: { steps: 0 } });
  appendLedger(row(0));
  expect(tail.poll(ID).step).toMatchObject({ from: 0, rows: [{ n: 0 }] });
});

test("a last line still being written is kept for the next read", () => {
  appendLedger(row(0));
  const tail = createStepTail();
  tail.poll(ID);
  const line = JSON.stringify(row(1));
  appendFileSync(file(), line.slice(0, 20));
  expect(tail.poll(ID).step).toBeNull();
  appendFileSync(file(), `${line.slice(20)}\n`);
  expect(tail.poll(ID).step).toMatchObject({ from: 1, rows: [{ n: 1, ts: T0 + 1 }] });
});

test("a replaced (shorter) file starts over with a reset; too many new rows are a reset without rows", () => {
  appendLedger(row(0));
  appendLedger(row(1));
  const tail = createStepTail();
  tail.poll(ID);
  truncateSync(file(), 0);
  appendLedger(row(9));
  expect(tail.poll(ID).step).toEqual({ from: 1, rows: [], reset: true });
  for (let i = 0; i < BSTEP_MAX_ROWS + 1; i++) appendLedger(row(i));
  expect(tail.poll(ID).step).toEqual({ from: BSTEP_MAX_ROWS + 2, rows: [], reset: true });
});

test("the history list numbers rows by their position in the file, the same n the frames use", async () => {
  appendLedger(row(5));
  appendLedger(row(1));
  expect((await sessionTimeline(ID)).map((r) => [r.ts - T0, r.n])).toEqual([[1, 1], [5, 0]]);
});
