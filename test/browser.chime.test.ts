import { describe, expect, test } from "bun:test";
import { SEEN_GRACE_MS, chimes, createBrowserChime, type ChimeDeps } from "../src/server/browser.chime.ts";

// test-only fixtures
const agent = (id: string) => ({ id, startedBy: "agent" as const });
const owner = (id: string) => ({ id, startedBy: "owner" as const });
const known = (id: string) => ({ id, starter: { agentType: "claude", cwd: "/work/site" } });
const unknown = (id: string) => ({ id, starter: null });

function setup(asleep = false) {
  const t = { now: 1_000_000 };
  const out = { plays: 0, errors: [] as string[], asleep, fail: false };
  const deps: ChimeDeps = {
    play: async () => { out.plays++; if (out.fail) throw new Error("no player"); },
    sleeping: () => out.asleep,
    onError: (e) => out.errors.push(e.message),
  };
  return { t, out, chime: createBrowserChime(deps, () => t.now) };
}

describe("browser chime", () => {
  test("which browsers chime: an agent's, a detected one with a known starter; not the owner's, not an unknown starter", () => {
    expect(chimes({ session: agent("a") })).toBe(true);
    expect(chimes({ session: owner("o") })).toBe(false);
    expect(chimes({ seen: known("s") })).toBe(true);
    expect(chimes({ seen: unknown("u") })).toBe(false);
  });
  test("the first look is silent, a later new agent browser plays once, and the same one never again", () => {
    const { chime, out } = setup();
    chime.observe([agent("b-1")], []);
    expect(out.plays).toBe(0);
    chime.observe([agent("b-1"), agent("b-2")], []);
    chime.observe([agent("b-1"), agent("b-2")], []);
    expect(out.plays).toBe(1);
  });
  test("an owner-started browser and an unknown-starter detected browser make no sound", () => {
    const { chime, t, out } = setup();
    chime.observe([], []);
    t.now += SEEN_GRACE_MS + 1;
    chime.observe([owner("b-owner-1")], [unknown("b-seen-1")]);
    expect(out.plays).toBe(0);
  });
  test("a detected browser with a known starter chimes, but not within the first seconds (the scan's first answer)", () => {
    const { chime, t, out } = setup();
    chime.observe([], []);
    t.now += 1000;
    chime.observe([], [known("b-seen-1")]);
    expect(out.plays).toBe(0);
    t.now += SEEN_GRACE_MS;
    chime.observe([], [known("b-seen-1"), known("b-seen-2")]);
    expect(out.plays).toBe(1);
  });
  test("no sound while the owner is asleep, and the browser is not announced later", () => {
    const { chime, out } = setup(true);
    chime.observe([], []);
    chime.observe([agent("b-1")], []);
    expect(out.plays).toBe(0);
    out.asleep = false;
    chime.observe([agent("b-1")], []);
    expect(out.plays).toBe(0);
  });
  test("a sound that fails is reported, not thrown", async () => {
    const { chime, out } = setup();
    out.fail = true;
    chime.observe([], []);
    chime.observe([agent("b-1")], []);
    await Promise.resolve();
    await Promise.resolve();
    expect(out.errors).toEqual(["no player"]);
  });
});
