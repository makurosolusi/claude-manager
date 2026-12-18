import { describe, expect, test } from "bun:test";
import { mutateGlobal, readGlobal, suggestGlobal } from "../src/brain/brain.global.store.ts";
import { addNote } from "../src/brain/brain.memory.ts";
import { PROFILE_DIGEST_MS } from "../src/brain/brain.memory.types.ts";
import { candidatesView } from "../src/brain/brain.profile.ts";
import type { CallbackAction, CallbackGrant } from "../src/telegram/telegram.contracts.ts";
import { createProfile, PROFILE_PUSH_PER_CHECK, proposalText } from "../src/telegram/telegram.profile.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MGR = "manager:11111111-2222-4333-8444-555555555555"; // test-only
const NOW = Date.parse("2026-12-01T00:00:00.000Z");

function setup(ready = true) {
  const pushed: OutItem[] = [];
  const logs: string[] = [];
  const issued: { action: CallbackAction; target: string; ttl: number }[] = [];
  const screens = createProfile({
    push: (i) => (pushed.push(i), true), issue: (action, target, ttl) => (issued.push({ action, target, ttl }), `n${issued.length}`),
    ready: () => ready, now: () => NOW, log: (l) => void logs.push(l),
  });
  const grant = (action: "profile.approve" | "profile.reject", target: string): CallbackGrant => ({ nonce: "n", action, target, chatId: 1, messageId: 2 });
  return { screens, pushed, logs, issued, grant };
}
const propose = (text: string, evidence?: string) => addNote({ scope: "global", text, actor: MGR, now: new Date(NOW), ...(evidence ? { evidence } : {}) });
const owner = (text: string) => addNote({ scope: "global", text, actor: "owner", now: new Date(NOW) });

describe("telegram profile: proposals are pushed", () => {
  test("a manager's proposal and a summarizer's suggestion are pushed with evidence, source and Approve / Reject", async () => {
    await propose("Always answer in plain words", "owner said so on 2026-11-30");
    await mutateGlobal((b) => void b.candidates.push({ id: `g${++b.seq}`, text: "Prefer small pull requests", scope: "global", pinned: false, createdAt: "2026-12-01T00:00:00.000Z", source: { by: "summarizer", project: "p" }, uses: 0 }));
    const s = setup();
    expect(s.screens.announce()).toBe(2);
    const [a, b] = s.pushed;
    expect(a!.text).toContain("from manager 11111111");
    expect(a!.text).toContain("Evidence: owner said so on 2026-11-30");
    expect(b!.text).toContain("from the summarizer");
    expect(a!.buttons![0]!.map((x) => x.text)).toEqual(["Approve", "Reject"]);
    expect(s.issued.map((i) => [i.action, i.target])).toEqual([["profile.approve", "g1"], ["profile.reject", "g1"], ["profile.approve", "g2"], ["profile.reject", "g2"]]);
    expect(a!.dedupe).toBe("profile:g1");
  });

  test("a proposal is announced once, a burst is capped per check, and nothing goes out while the channel is not ready", async () => {
    for (let i = 0; i < PROFILE_PUSH_PER_CHECK + 2; i++) await propose(`Distinct rule number ${i} about ${["tabs", "naming", "reviews", "commits", "tests"][i]}`);
    expect(setup(false).screens.announce()).toBe(0);
    const s = setup();
    expect(s.screens.announce()).toBe(PROFILE_PUSH_PER_CHECK);
    expect(s.screens.announce()).toBe(2);
    expect(s.screens.announce()).toBe(0);
  });

  test("one digest line a week names the waiting and the recently expired proposals; it is not counted as a proposal", async () => {
    await propose("Keep answers short");
    await mutateGlobal((b) => void (b.expired = [{ id: "g9", text: "Prefer tabs", scope: "global", pinned: false, createdAt: "2026-11-01T00:00:00.000Z", source: { by: MGR }, uses: 0, expiredAt: "2026-11-30T00:00:00.000Z" }]));
    const s = setup();
    expect(s.screens.announce()).toBe(1);
    const digest = s.pushed.filter((p) => p.kind === "summary");
    expect(digest).toEqual([{ kind: "summary", urgent: false, dedupe: `profile-digest:${Math.floor(NOW / PROFILE_DIGEST_MS)}`, text: "Suggested notes for every project this week: 1 expired undecided, 1 waiting. None of them blocks work." }]);
    s.screens.announce();
    expect(s.pushed.filter((p) => p.kind === "summary")).toHaveLength(1);
  });

  test("a failing push is logged and swallowed: the check never throws", async () => {
    await propose("Keep answers short");
    const logs: string[] = [];
    const screens = createProfile({ push: () => { throw new Error("boom"); }, issue: () => "n", ready: () => true, now: () => NOW, log: (l) => void logs.push(l) });
    expect(screens.announce()).toBe(0);
    expect(logs[0]).toContain("not announced: boom");
  });
});

describe("conflicts are flagged, never blocking", () => {
  test("a proposal that contradicts an active note lists it; the message shows it and approve still works", async () => {
    await owner("Run the dev server on port 3000 for every project");
    const r = await propose("Run the dev server on port 4000 for every project");
    expect(r.pending).toBe(true);
    const c = readGlobal().brain.candidates[0]!;
    expect(c.conflicts).toEqual(["g1"]);
    expect(proposalText(c, [...readGlobal().brain.items, c])).toContain('May conflict with g1 "Run the dev server on port 3000 for every project"');
    const s = setup();
    expect(await s.screens.answer(s.grant("profile.approve", c.id))).toContain("Approved g");
    expect(readGlobal().brain.items).toHaveLength(2);
  });

  test("a summarizer suggestion has no stored conflicts; they are worked out when shown", async () => {
    await owner("Run the dev server on port 3000 for every project");
    await suggestGlobal("p", ["Run the dev server on port 4000 for every project"], "2026-12-01T00:00:00.000Z");
    expect(readGlobal().brain.candidates[0]!.conflicts).toBeUndefined();
    expect(candidatesView(readGlobal().brain)[0]!.conflicts).toEqual(["g1"]);
  });
});

describe("telegram profile: buttons and /memory", () => {
  test("Approve stamps the owner's approval via telegram; Reject drops it; a decided proposal answers plainly", async () => {
    await propose("Always answer in plain words");
    await propose("Never use tabs in any project");
    const s = setup();
    expect(await s.screens.answer(s.grant("profile.approve", "g1"))).toBe("Approved g3: Always answer in plain words");
    expect(readGlobal().brain.items[0]!.approval).toEqual({ by: "owner", at: "2026-12-01T00:00:00.000Z", via: "telegram" });
    expect(await s.screens.answer(s.grant("profile.reject", "g2"))).toBe("Rejected g2.");
    expect(readGlobal().brain.candidates).toEqual([]);
    expect(await s.screens.answer(s.grant("profile.reject", "g2"))).toContain("already decided");
  });

  test("/memory lists active notes (legacy marked) and pending ones", async () => {
    await mutateGlobal((b) => void b.items.push({ id: "g9", text: "Old rule from before approval", scope: "global", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "manager:old" }, uses: 0 }));
    await owner("Reply in Indonesian");
    await propose("Never use tabs in any project");
    const out = await setup().screens.command("");
    expect(out).toContain("Notes for every project (2):");
    expect(out).toContain("g9 Old rule from before approval (unverified)");
    expect(out).toMatch(/g\d+ Reply in Indonesian\n/);
    expect(out).toContain("Waiting for you (1):");
    expect(out).toContain("Never use tabs in any project");
  });

  test("/memory forget, edit and confirm act as the owner", async () => {
    await mutateGlobal((b) => void b.items.push({ id: "g9", text: "Old rule from before approval", scope: "global", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "manager:old" }, uses: 0 }));
    const { screens } = setup();
    expect(await screens.command("confirm g9")).toContain("Confirmed g9");
    expect(readGlobal().brain.items[0]!.approval).toMatchObject({ by: "owner", via: "telegram" });
    expect(await screens.command("edit g9 Reply In Plain Words")).toBe("Changed g9: Reply In Plain Words");
    expect(readGlobal().brain.items[0]!.text).toBe("Reply In Plain Words");
    expect(await screens.command("forget g9")).toContain("Forgot g9");
    expect(readGlobal().brain.items).toEqual([]);
  });

  test("/memory forget on a proposal rejects it; bad input explains the usage", async () => {
    await propose("Never use tabs in any project");
    const { screens } = setup();
    expect(await screens.command("forget g1")).toBe("Rejected g1.");
    expect(readGlobal().brain.candidates).toEqual([]);
    expect(await screens.command("forget")).toContain("Name a note");
    expect(await screens.command("edit g1")).toContain("Say what it should read");
    await expect(screens.command("forget g404")).rejects.toThrow("no global note g404");
  });
});
