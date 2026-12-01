import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { cursorDir, pendingFor } from "../src/events/events.deliver.ts";
import { appendEvent, EVENTS_ROTATE_BYTES, eventsPath, eventsRotatedPath, eventText } from "../src/events/events.log.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const A = "/work/a";
const B = "/work/b";

describe("events.log", () => {
  test("templates only, masked, capped, seq increases", async () => {
    const e1 = await appendEvent("grant.added", A, "Bash(git push) for 30m");
    const e2 = await appendEvent("sleep.on", null);
    expect(e1.text).toBe("Grant added: Bash(git push) for 30m");
    expect(e2.seq).toBe(e1.seq + 1);
    expect(eventText("cells.changed", "x".repeat(900))).toHaveLength(500);
    expect(eventText("reminder.due", `sk-ant-api03-${"A1b2C3d4".repeat(6)}`)).not.toContain("A1b2C3d4");
    expect(() => eventText("nope" as never)).toThrow(/unknown event kind/);
  });

  test("rotates to events.jsonl.1 past 1 MB and keeps seq monotonic", async () => {
    const big = JSON.stringify({ seq: 1, at: "x", kind: "sleep.on", project: null, text: "p".repeat(EVENTS_ROTATE_BYTES) });
    mkdirSync(dirname(eventsPath()), { recursive: true });
    appendFileSync(eventsPath(), `${big}\n`);
    const e = await appendEvent("sleep.off", null);
    expect(existsSync(eventsRotatedPath())).toBe(true);
    expect(e.seq).toBe(2);
    expect(statSync(eventsPath()).size).toBeLessThan(1000);
  });
});

describe("pendingFor", () => {
  test("a new session starts at EOF and hears nothing old; then hears new events once", async () => {
    await appendEvent("sleep.on", null);
    expect(pendingFor("s1", A)).toBe("");
    expect(existsSync(`${cursorDir()}/s1.json`)).toBe(true);
    await appendEvent("budget.level", null, "high");
    expect(pendingFor("s1", A)).toBe("- Budget level changed: high");
    expect(pendingFor("s1", A)).toBe("");
  });

  test("a session before any log exists hears the first events", async () => {
    expect(pendingFor("s0", A)).toBe("");
    await appendEvent("sleep.on", null);
    expect(pendingFor("s0", A)).toContain("sleep mode turned on");
  });

  test("filters by project, global events reach everyone, cursor advances past skipped ones", async () => {
    pendingFor("sa", A);
    pendingFor("sb", B);
    await appendEvent("cells.changed", A, "a only");
    await appendEvent("preset.changed", null, "everyone");
    expect(pendingFor("sa", A)).toBe("- Worker cells changed: a only\n- Permission preset changed: everyone");
    expect(pendingFor("sb", B)).toBe("- Permission preset changed: everyone");
    expect(pendingFor("sb", B)).toBe("");
  });

  test("fast path reads nothing when the size equals the cursor", async () => {
    await appendEvent("sleep.on", null);
    pendingFor("sf", A);
    chmodSync(eventsPath(), 0o000); // any open() would now fail: only stat may run
    try {
      expect(pendingFor("sf", A)).toBe("");
    } finally {
      chmodSync(eventsPath(), 0o600);
    }
    expect(JSON.parse(readFileSync(`${cursorDir()}/sf.json`, "utf8")).offset).toBe(statSync(eventsPath()).size);
  });

  test("caps the output and says how many more", async () => {
    pendingFor("sc", A);
    for (let i = 0; i < 40; i++) await appendEvent("grant.added", A, `${"g".repeat(80)} ${i}`);
    const out = pendingFor("sc", A);
    expect(out.length).toBeLessThan(1700);
    expect(out).toMatch(/\n\+\d+ more: claude-manager remind list$/);
  });

  test("survives rotation: finishes the rotated file, then reads the new one", async () => {
    await appendEvent("sleep.on", null);
    pendingFor("sr", A);
    await appendEvent("grant.added", A, "before rotation");
    const pad = JSON.stringify({ seq: 99, at: "x", kind: "sleep.on", project: "/other", text: "p".repeat(EVENTS_ROTATE_BYTES) });
    appendFileSync(eventsPath(), `${pad}\n`);
    await appendEvent("grant.added", A, "after rotation"); // rotates first
    expect(existsSync(eventsRotatedPath())).toBe(true);
    expect(pendingFor("sr", A)).toBe("- Grant added: before rotation\n- Grant added: after rotation");
    expect(pendingFor("sr", A)).toBe("");
  });

  test("rejects an unsafe session id", () => {
    expect(() => pendingFor("../x", A)).toThrow(/invalid session id/);
  });
});
