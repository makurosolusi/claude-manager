import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { soundSettingsOf } from "../src/sounds/sounds.config.ts";
import { defaultSound } from "../src/sounds/sounds.default.ts";
import { runSoundHook } from "../src/sounds/sounds.hook.ts";
import { setEventSound } from "../src/sounds/sounds.store.ts";
import type { SoundEvent } from "../src/sounds/sounds.types.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { EventRow } from "../src/web/components/settings.sounds.tsx";
import { hearSound, type HearDeps } from "../src/web/lib/sound.ring.ts";
import { makeSnapshot } from "./hook.fixture.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SESSION = "sess-report-1";
const busy = () => writeBeat(SESSION, "w1", { v: 1, ts: Date.now() - 1000, ev: "tool", type: "coder" });
const SOUNDS = { soundReport: "system:Glass", soundTurnEnd: "system:Basso" };

/** The event the Stop hook rang, or null. `text` is the turn's closing message. */
async function rang(config: Record<string, unknown>, input: Record<string, unknown> = {}, text: unknown = "Done.") {
  const f = soundsFixture(ctx);
  f.config(config);
  const told: SoundEvent[] = [];
  const stop = { hook_event_name: "Stop", session_id: SESSION, cwd: ctx.home, last_assistant_message: text, ...input };
  await runSoundHook(["stop"], f.hookDeps(stop, { env: {}, tell: async (e) => void told.push(e) }));
  expect(f.played).toHaveLength(told.length);
  return told[0] ?? null;
}

test("report is on for a desktop and off for a headless box", () => {
  expect(defaultSound("report", "darwin", {})).toBe("app:message");
  expect(defaultSound("report", "linux", {})).toBeNull();
});

describe("the Stop hook's one sound", () => {
  test("a closing text is a report while a worker runs, and with none when all_done has no sound of its own", async () => {
    expect(await rang(SOUNDS)).toBe("report");
    busy();
    expect(await rang(SOUNDS)).toBe("report");
    expect(await rang({ soundReport: "system:Glass" })).toBe("report"); // every other hook sound off
  });

  test("all_done with its own sound wins once no worker runs, not before", async () => {
    const both = { ...SOUNDS, soundAllDone: "system:Glass" };
    expect(await rang(both)).toBe("all_done");
    busy();
    expect(await rang(both)).toBe("report");
  });

  test("without a text, or with report off, the turn end sounds as before", async () => {
    for (const text of [undefined, "", "  \n", 3]) expect(await rang(SOUNDS, {}, text ?? null)).toBe("all_done");
    expect(await rang({ ...SOUNDS, soundReport: null })).toBe("all_done");
    busy();
    expect(await rang(SOUNDS, {}, " ")).toBe("turn_end");
  });

  test("a worker's own stop is silent", async () => {
    expect(await rang(SOUNDS, { agent_id: "abc" })).toBeNull();
  });

  test("no report sound in quiet hours", async () => {
    const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
    const quietHours = `${hm(Date.now() - 3_600_000)}-${hm(Date.now() + 3_600_000)}`;
    expect(await rang({ ...SOUNDS, telegram: { quietHours } })).toBe("all_done");
  });

  test("no report sound while the owner sleeps; an unreadable sleep state counts as awake", async () => {
    const row = { read: "allow", edit: "allow", test: "allow", git: "ask", shell: "default", web: "ask", agents: "allow", mcp: "default", push: "ask" };
    const sleep = { since: "2026-11-28T01:00:00.000Z", until: new Date(Date.now() + 3_600_000).toISOString(), projectDir: realpathSync(ctx.home), maxContinues: 3, mainRow: row };
    mkdirSync(join(policySnapshotPath(), ".."), { recursive: true });
    writeFileSync(policySnapshotPath(), JSON.stringify(makeSnapshot({ sleep } as never)));
    expect(await rang(SOUNDS)).toBe("all_done");
    writeFileSync(policySnapshotPath(), "{");
    expect(await rang(SOUNDS)).toBe("report");
  });
});

describe("a picked turn_end sound", () => {
  test("is the report's sound until report is picked; off stays off", () => {
    expect(soundSettingsOf({ soundTurnEnd: "system:Basso" }).events.report).toBe("system:Basso");
    expect(soundSettingsOf({ soundTurnEnd: "system:Basso", soundReport: null }).events.report).toBeNull();
    expect(soundSettingsOf({ soundTurnEnd: null }).events.report).toBe(defaultSound("report"));
  });

  test("picking turn_end today leaves the report sound as it was", async () => {
    const f = soundsFixture(ctx);
    f.config({});
    const report = async () => soundSettingsOf((await loadConfig()) as unknown as Record<string, unknown>).events.report;
    const before = await report();
    await setEventSound("turn_end", "system:Basso", { systemDir: f.systemDir });
    expect(await report()).toBe(before);
    expect(await report()).not.toBe("system:Basso");
  });

  test("picking the app's own sound for report afterwards is kept", async () => {
    const f = soundsFixture(ctx);
    f.config({ soundTurnEnd: "system:Basso" });
    await setEventSound("report", "app:message", { systemDir: f.systemDir });
    expect(soundSettingsOf((await loadConfig()) as unknown as Record<string, unknown>).events.report).toBe("app:message");
  });
});

test("a page hears report and turn_end of one moment once", async () => {
  const store = new Map<string, string>();
  const played: SoundEvent[] = [];
  const deps: HearDeps = {
    at: { hostname: "192.168.1.5", port: "5757" }, unlocked: () => true, play: async (e) => void played.push(e),
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
  };
  for (const [event, at] of [["report", 10_000], ["turn_end", 10_500]] as const) {
    await hearSound({ type: "sound", id: event, event, soft: false, port: 5757, at }, deps);
  }
  expect(played).toEqual(["report"]);
});

test("a row's hint describes its select; a row without one is unchanged", () => {
  const row = (hint?: string) => renderToStaticMarkup(createElement(EventRow, { id: "report", label: "A report appears", hint, value: null, available: [], disabled: false, onPick: () => {}, onTest: () => {} }));
  const [, id] = /<p id="([^"]+)"[^>]*>Once per report\.<\/p>/.exec(row("Once per report."))!;
  expect(row("Once per report.")).toContain(`aria-describedby="${id}"`);
  expect(row()).not.toContain("aria-describedby");
  expect(row()).not.toMatch(/<p[ >]/);
});
