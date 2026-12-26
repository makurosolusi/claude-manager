import { describe, expect, test } from "bun:test";
import type { Approval } from "../src/host/approvals.ts";
import { STOPPED_MESSAGE } from "../src/host/manager.lifecycle.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { settledText } from "../src/web/components/approval.parts.tsx";
import { historyRows } from "../src/web/components/needs.history.tsx";
import { approvalAnswer } from "../src/web/lib/answer.detail.ts";
import { alreadyAnswered, whoAnswered } from "../src/web/lib/approval.summary.ts";
import { subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";

const ID = "3f2a9c1e-0000-4000-8000-000000000001"; // test-only id
const BY = `manager:${ID}`;
const approval = { id: "a", managerId: "m", tool: "Bash", kind: "tool", input: { command: "ls" }, status: "allowed", by: BY, createdAt: "2026-12-12T10:00:00.000Z" } as unknown as Approval;

test("a request closed by a stopped chat is not told as refused", () => {
  const row = approvalAnswer({ ...approval, status: "denied", by: "host", message: STOPPED_MESSAGE }, {});
  expect([row.stopped, row.answer, row.answerTone]).toEqual([true, "Chat stopped", "warning"]);
  expect(row.fields.map(([k]) => k)).not.toContain("Your note");
});

describe("an answer a manager gave", () => {
  test("an unknown manager is 'a manager', never the id", () => {
    expect(whoAnswered(BY, {})).toBe("a manager");
    expect(alreadyAnswered(`already answered by ${BY}`, {})).toBe("Decided by a manager");
    setCurrentLang("id");
    try {
      expect(alreadyAnswered(`already answered by ${BY}`, {})).toBe("Diputuskan seorang manager");
    } finally {
      setCurrentLang("en");
    }
  });

  test("a known one shows its name, marked as not the owner's answer, everywhere", async () => {
    const off = subscribeManagerRows({ on: () => () => {} } as never, () => {}, { fetchRows: async () => [{ id: ID, callName: "parrot", status: "waiting" }] as never, doc: { visibilityState: "hidden", addEventListener() {}, removeEventListener() {} } as never, timers: { setTimeout: () => 0, clearTimeout() {} } as never });
    await Bun.sleep(0);
    try {
      const row = approvalAnswer(approval, {});
      expect(row.decidedBy).toBe("Decided by Manager parrot");
      expect(row.fields).toContainEqual(["Answered by", "Manager parrot"]);
      expect(row.fields.map(([k]) => k)).not.toContain("Your answer");
      expect(historyRows([approval], [], {})[0]!.text).toBe("Bash allowed · Decided by Manager parrot");
      expect(settledText(approval, {})).toBe("Allowed · Decided by Manager parrot");
      expect(alreadyAnswered(`already answered by ${BY}`, {})).toBe("Decided by Manager parrot");
    } finally {
      off();
    }
  });
});
