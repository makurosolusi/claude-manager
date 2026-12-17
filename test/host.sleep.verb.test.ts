import { describe, expect, test } from "bun:test";
import { sleepVerbs } from "../src/host/host.sleep.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { HOST_VERBS } from "../src/host/host.types.ts";
import type { SleepEvent } from "../src/policy/sleep.events.ts";

// The `sleep.changed` poke: one `sleep` event per logged change, none for a repeat, a forged poke or a change from before this host started.

const ev = (id: string): SleepEvent => ({ id, at: "2026-12-18T22:00:00.000Z", action: "on", by: "manager:m1", reason: "x" });
const call = (v: ReturnType<typeof sleepVerbs>) => v["sleep.changed"]!({}, undefined as never) as { sent: boolean };

describe("sleepVerbs", () => {
  test("a new logged change is sent once; a repeated poke sends nothing", () => {
    let last: SleepEvent | null = ev("a");
    const sent: HostEvent[] = [];
    const v = sleepVerbs({ emit: (e) => sent.push(e), last: () => last });
    expect(call(v)).toEqual({ sent: false }); // already on the log when the host started: not announced again
    last = ev("b");
    expect(call(v)).toEqual({ sent: true });
    expect(call(v)).toEqual({ sent: false });
    expect(sent).toEqual([{ type: "sleep", event: ev("b") }]);
  });

  test("with no log there is nothing to send, whatever the poke", () => {
    const sent: HostEvent[] = [];
    const v = sleepVerbs({ emit: (e) => sent.push(e), last: () => null });
    expect(call(v)).toEqual({ sent: false });
    expect(sent).toEqual([]);
  });

  test("an unreadable log is logged and read as empty: the host still starts and the poke does not throw", () => {
    const lines: string[] = [];
    const sent: HostEvent[] = [];
    const v = sleepVerbs({ emit: (e) => sent.push(e), last: () => { throw new Error("EACCES"); }, log: (l) => lines.push(l) });
    expect(call(v)).toEqual({ sent: false });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("EACCES");
    expect(sent).toEqual([]);
  });

  test("the verb is a host verb", () => expect(HOST_VERBS).toContain("sleep.changed"));
});
