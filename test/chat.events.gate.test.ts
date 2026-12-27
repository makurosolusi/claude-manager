import { expect, test } from "bun:test";
import { mapLine } from "../src/host/chat.events.ts";
import { TURN_END_PREFIX } from "../src/policy/turn.end.ts";
import { gateReason } from "../src/verify/verify.gate.ts";
import { GATE_FEEDBACK_PREFIX } from "../src/verify/verify.types.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";

const open = { rid: "r-aaaa1111", risk: { level: "low", reasons: [] } } as unknown as ReportRecord;

test("the verify-stop gate text reaches the manager (the hook reason) but the owner's chat maps it to nothing", () => {
  const reason = gateReason([open]);
  expect(reason.startsWith(GATE_FEEDBACK_PREFIX)).toBe(true); // what the hook hands the manager
  expect(mapLine({ type: "user", isSynthetic: true, message: { content: `Stop hook feedback:\n[claude-manager]: ${reason}` } })).toBeNull();
  expect(mapLine({ type: "user", isSynthetic: true, message: { content: "[Request interrupted by user]" } })).toEqual({ type: "notice", text: "[Request interrupted by user]" });
});

test("the open-work block of the verify-stop hook maps to nothing in the owner's chat", () => {
  expect(mapLine({ type: "user", isSynthetic: true, message: { content: `Stop hook feedback:\n[claude-manager]: ${TURN_END_PREFIX} (1): T-1 x (not started).` } })).toBeNull();
});
