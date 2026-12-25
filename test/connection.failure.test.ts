import { expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import { failureOf, retryingSameConnection } from "../src/host/connection.failure.ts";

const first429 = (delayMs: number) => ({ type: "retry", attempt: 1, max: 10, delayMs, error: "rate_limit_error", status: 429 }) as UiEvent;
const waits = (ev: UiEvent) => retryingSameConnection(ev, failureOf(ev)!);

test("a first 429 retry is left to Claude Code only when its wait is short or unsaid", () => {
  expect(waits(first429(2_000))).toBe(true);
  expect(waits(first429(0))).toBe(true);
  expect(waits(first429(1_833_000))).toBe(false);
});
