import { describe, expect, test } from "bun:test";
import { mutateGlobal, readGlobal, suggestGlobal } from "../src/brain/brain.global.store.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import { addNote, confirmNote, decideCandidate } from "../src/brain/brain.memory.ts";
import { PROFILE_PENDING_MAX, type MemoryItem } from "../src/brain/brain.memory.types.ts";
import { approvalOf, profileRefusal } from "../src/brain/brain.profile.ts";
import { ensureBrainDir } from "../src/brain/brain.paths.ts";
import { defaultMeta, writeMeta } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { loadConfigSync, saveConfig } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MGR = "manager:11111111-2222-4333-8444-555555555555"; // test-only
const NOW = "2026-12-01T00:00:00.000Z";
const inject = () => summaryFor(emptyBrain(), { source: "startup", path: "/b.md", now: Date.parse(NOW) });
const propose = (text: string, actor: `manager:${string}` | "owner" = MGR) => addNote({ scope: "global", text, actor, now: new Date(NOW) });

describe("owner profile: approval", () => {
  test("a manager's global add is pending and never injected", async () => {
    const r = await propose("Always answer in plain words");
    expect(r).toMatchObject({ pending: true, merged: false, item: { id: "g1" } });
    expect(readGlobal().brain.items).toEqual([]);
    expect(readGlobal().brain.candidates).toMatchObject([{ id: "g1", source: { by: MGR } }]);
    expect(inject()).toBe("");
  });

  test("owner approve makes it active, stamped with who, when and how, and it is injected without the unverified tag", async () => {
    const c = (await propose("Always answer in plain words")).item;
    await decideCandidate(c.id, true, new Date(NOW), undefined, "owner", "telegram");
    expect(readGlobal().brain.items).toMatchObject([{ id: "g2", text: "Always answer in plain words", approval: { by: "owner", at: NOW, via: "telegram" } }]);
    const s = inject();
    expect(s).toContain("## Owner profile (owner-approved)");
    expect(s).toContain("- Always answer in plain words\n");
    expect(s).not.toContain("(unverified)");
  });

  test("dismiss drops the proposal; only the owner may decide", async () => {
    const c = (await propose("Prefer small commits")).item;
    await expect(decideCandidate(c.id, true, new Date(NOW), undefined, MGR)).rejects.toThrow("only the owner");
    await decideCandidate(c.id, false);
    expect(readGlobal().brain).toMatchObject({ items: [], candidates: [] });
  });

  test("a legacy note stays active as unverified until the owner confirms it", async () => {
    await mutateGlobal((b) => {
      b.items.push({ id: `g${++b.seq}`, text: "Keep replies short", scope: "global", pinned: false, createdAt: "2026-11-20T00:00:00.000Z", source: { by: MGR }, uses: 0 });
    });
    expect(readGlobal().brain.items[0]!.approval).toEqual({ by: "legacy", at: "2026-11-20T00:00:00.000Z", via: "migration" });
    expect(inject()).toContain("- Keep replies short (unverified)");
    await expect(confirmNote("g1", MGR)).rejects.toThrow("only the owner");
    await confirmNote("g1", "owner", "dashboard", new Date(NOW));
    expect(readGlobal().brain.items[0]!.approval).toEqual({ by: "owner", at: NOW, via: "dashboard" });
    expect(inject()).toContain("- Keep replies short\n");
  });

  test("approvalOf: the owner's own notes are owner-approved, others legacy", () => {
    const n = { id: "g1", text: "x", scope: "global", pinned: false, createdAt: NOW, uses: 0 } as const;
    expect(approvalOf({ ...n, source: { by: "owner" } } as MemoryItem).by).toBe("owner");
    expect(approvalOf({ ...n, source: { by: "summarizer" } } as MemoryItem)).toEqual({ by: "legacy", at: NOW, via: "migration" });
  });
});

describe("owner profile: guards", () => {
  test.each([
    ["an email", "Reach me at jane.doe@example.com"],
    ["a phone number", "My number is +62 812 3456 7890"],
    ["a card-like number", "Card 4111 1111 1111 1111 is mine"],
    ["a street address", "I live at 221 Baker Street"],
    ["a street address", "Alamat saya Jalan Merdeka"],
    ["a secret", "token=abcdef123456789"],
  ])("refuses %s", async (_what, text) => {
    expect(profileRefusal(text)).not.toBeNull();
    await expect(propose(text)).rejects.toThrow("refused");
    expect(readGlobal().brain.candidates).toEqual([]);
  });

  test("refuses personal data in the evidence too; a first name is fine", async () => {
    await expect(addNote({ scope: "global", text: "Call the owner Budi", actor: MGR, evidence: "mail budi@example.com" })).rejects.toThrow("refused");
    expect(profileRefusal("Call the owner Budi")).toBeNull();
    const ok = await addNote({ scope: "global", text: "Call the owner Budi", actor: MGR, evidence: "  call me Budi  " });
    expect(ok.item.evidence).toBe("call me Budi");
  });

  test(`at most ${PROFILE_PENDING_MAX} proposals wait; a new one drops the oldest to expired, never an error`, async () => {
    for (let i = 0; i < PROFILE_PENDING_MAX; i++) await propose(`Distinct preference number ${i} about topic${"x".repeat(i)}`);
    const r = await propose("One proposal too many here");
    expect(r).toMatchObject({ pending: true, merged: false });
    const b = readGlobal().brain;
    expect(b.candidates).toHaveLength(PROFILE_PENDING_MAX);
    expect(b.candidates.at(-1)!.text).toBe("One proposal too many here");
    expect(b.candidates.some((c) => c.id === "g1")).toBe(false);
    expect(b.expired).toMatchObject([{ id: "g1", text: "Distinct preference number 0 about topic", expiredAt: NOW }]);
  });

  test("summarizer suggestions from a private project are skipped, others are filed", async () => {
    const cwd = "/work/secret-app"; // test-only path, never touched
    saveConfig({ ...loadConfigSync(), privateProjects: [cwd] });
    ensureBrainDir("secret-app");
    writeMeta("secret-app", { ...defaultMeta(), cwd });
    expect(await suggestGlobal("secret-app", ["Prefer small pull requests"], NOW)).toBe(0);
    expect(await suggestGlobal("open-app", ["Prefer small pull requests"], NOW)).toBe(1);
    expect(readGlobal().brain.candidates).toMatchObject([{ source: { project: "open-app", by: "summarizer" } }]);
  });
});
