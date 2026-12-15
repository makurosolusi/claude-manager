import { afterEach, describe, expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import { TurnResults } from "../src/host/connection.turns.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import type { CutBy } from "../src/host/manager.record.ts";
import { classifyTurn, type TurnFailureInput } from "../src/host/turn.error.classify.ts";
import { SLEEP_UNATTENDED_DENY } from "../src/policy/policy.sleep.constants.ts";
import { memPort } from "./connection.port.fixture.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Order point (3): the interrupted marker says what interrupted the turn (a person, a named host rule, an automatic
// policy deny, or Claude Code itself) instead of a generic "a stop or a message sent with now".

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const T0 = Date.parse("2026-12-16T14:00:00Z"); // test-only clock

const interrupted = (o: { cut?: CutBy; events?: UiEvent[] } = {}): TurnFailureInput => ({
  result: { subtype: "error_during_execution", text: "", errors: [], terminalReason: "interrupted" },
  events: o.events ?? [], exit: null, stderr: "", garbled: 0, retried: false, ...(o.cut ? { cut: o.cut } : {}),
});
const denied = (preview: string): UiEvent => ({ type: "tool_result", toolUseId: "tu1", isError: true, preview });

describe("the interrupted marker names who did it", () => {
  test("the owner, a host rule, an automatic policy deny, or Claude Code itself", () => {
    expect(classifyTurn(interrupted({ cut: { by: "owner" } })).cause).toBe("The turn was interrupted by the owner (a person)");
    expect(classifyTurn(interrupted({ cut: { by: "budget", rule: "the budget guard (daily cap)" } })).cause).toBe("The turn was interrupted by the budget guard (daily cap); no person did it");
    expect(classifyTurn(interrupted({ cut: { by: "send-now" } })).cause).toBe('The turn was interrupted by a new message sent with "now"; no person did it');
    expect(classifyTurn(interrupted({ cut: { by: "host" } })).cause).toBe("The turn was interrupted by the host; no person did it");
    for (const why of [SLEEP_UNATTENDED_DENY, "claude-manager: push is owner-only in a scheduled job run"]) {
      expect(classifyTurn(interrupted({ events: [denied(why)] })).cause).toBe("The turn was interrupted by Claude Code after a tool call the policy denied automatically; no person did it");
    }
    const none = classifyTurn(interrupted({ events: [denied("exit code 1")] }));
    expect(none).toMatchObject({ class: "interrupted", cause: "The turn was interrupted by Claude Code itself; no person and no host interrupt was recorded" });
    expect(none.cause).not.toContain('a stop or a message sent with "now"');
  });

  test("a tool's own output that mentions claude-manager, or a deny that is not the last call, is no policy deny", () => {
    const itself = "The turn was interrupted by Claude Code itself; no person and no host interrupt was recorded";
    const failingTest = denied("error: expect(received).toBe(expected)\n  at claude-manager src/host/x.ts: claude-manager: bad");
    expect(classifyTurn(interrupted({ events: [failingTest] })).cause).toBe(itself);
    expect(classifyTurn(interrupted({ events: [denied("bun test v1.4\nclaude-manager: 3 fail")] })).cause).toBe(itself);
    const laterOk: UiEvent = { type: "tool_result", toolUseId: "tu2", isError: false, preview: "" };
    expect(classifyTurn(interrupted({ events: [denied(SLEEP_UNATTENDED_DENY), laterOk] })).cause).toBe(itself);
  });

  test("TurnResults keeps a good tool result (without its text), so an earlier deny does not colour the marker", () => {
    const notes: { ok: boolean; error?: TurnError }[] = [];
    const t = new TurnResults({
      registry: { noteTurn: (_id, r) => void notes.push(r), lastTurnUuid: () => "u1", list: () => [{ id: "m" } as ManagerRecord], childStderr: () => "", resendTurn: async () => true },
      port: memPort([]), now: () => T0, log: () => undefined, timers: { set: () => 0, clear: () => undefined },
    });
    const end = { type: "turn_end", subtype: "error_during_execution", isError: true, costUsd: 0, durationMs: 1, terminalReason: "interrupted", userMessageUuid: "u1" } as const;
    t.note("m", denied(SLEEP_UNATTENDED_DENY));
    t.note("m", { type: "tool_result", toolUseId: "tu2", isError: false, preview: "secret-ish output" });
    t.end("m", end, undefined, false);
    expect(notes.at(-1)?.error?.message).toContain("Claude Code itself");
    t.note("m", denied(SLEEP_UNATTENDED_DENY));
    t.end("m", end, undefined, false);
    expect(notes.at(-1)?.error?.message).toContain("the policy denied automatically");
  });

  test("lastError carries the cut the turn_end brought", () => {
    const notes: { ok: boolean; error?: TurnError }[] = [];
    const t = new TurnResults({
      registry: { noteTurn: (_id, r) => void notes.push(r), lastTurnUuid: () => "u1", list: () => [{ id: "m" } as ManagerRecord], childStderr: () => "", resendTurn: async () => true },
      port: memPort([]), now: () => T0, log: () => undefined, timers: { set: () => 0, clear: () => undefined },
    });
    const ev = { type: "turn_end", subtype: "error_during_execution", isError: true, costUsd: 0, durationMs: 1, terminalReason: "interrupted", userMessageUuid: "u1", cut: { by: "budget", rule: "the budget guard (daily cap)" } } as const;
    t.end("m", ev, undefined, false);
    expect(notes.at(-1)).toMatchObject({ ok: false, error: { class: "interrupted", message: "The turn was interrupted by the budget guard (daily cap); no person did it; nothing to do" } });
  });

  test("a host interrupt the child acks: its turn_end carries who cut it", async () => {
    const s = setup({ fixture: "interrupt" });
    const m = await s.reg.start({ cwd: projectIn(home.home, "proj"), prompt: "run sleep 60" });
    await s.until(() => s.evs().find((e) => e.type === "message" && e.toolUses.length > 0), "tool call");
    await s.reg.interrupt(m.id, { by: "send-now", rule: 'a new message sent with "now"' });
    const end = await s.turnEnd();
    expect(end).toMatchObject({ type: "turn_end", terminalReason: "interrupted", cut: { by: "send-now", rule: 'a new message sent with "now"' } });
    expect(one(s.reg, m.id).status).not.toBe("suspended");
  });
});
