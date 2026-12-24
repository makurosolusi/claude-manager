import { describe, expect, test } from "bun:test";
import { applyOps, brainProblems, checkText, looksSecret, sanitizeText } from "../src/brain/brain.ops.ts";
import { parseBrain, renderBrain } from "../src/brain/brain.render.ts";
import { BRAIN_CAPS, emptyBrain, type Brain, type BrainOp } from "../src/brain/brain.types.ts";

const NOW = "2026-11-28T10:00:00.000Z";
const model = { source: "model" as const, session: "3f2a91c0-aaaa", now: NOW };
const owner = { source: "owner" as const, now: NOW };

function sample(): Brain {
  const ops: BrainOp[] = [
    { op: "add", section: "goal", text: "Ship v0.6.1 Brain" },
    { op: "add", section: "decisions", text: "Brain lives outside the repo", why: "no commit noise" },
    { op: "add", section: "tasks", text: "[x] write the store" },
    { op: "add", section: "donts", text: "Never touch src/legacy" },
  ];
  const b = applyOps(emptyBrain(), ops, model).brain;
  return applyOps(b, [{ op: "pin", id: "b4", pinned: true }], owner).brain;
}

describe("render / parse", () => {
  test("round trip is lossless", () => {
    const b = sample();
    const md = renderBrain(b);
    expect(md).toContain("## Open tasks");
    expect(md).toContain("- Never touch src/legacy <!-- id:b4 src:model at:2026-11-28T10:00:00.000Z ses:3f2a91c0 pin -->");
    expect(parseBrain(md)).toEqual(b);
    expect(renderBrain(parseBrain(md))).toBe(md);
  });

  test("the pieces of a split note after the first carry cont:<firstId> and it round-trips", () => {
    const long = `${"Queued request that is long. ".repeat(12)}Small; do it after the release.`;
    const b = applyOps(emptyBrain(), [{ op: "add", section: "tasks", text: long }], model).brain;
    const items = b.sections.tasks;
    expect(items.length).toBeGreaterThan(1);
    expect(items[0]!.cont).toBeUndefined();
    for (const it of items.slice(1)) expect(it.cont).toBe(items[0]!.id);
    const md = renderBrain(b);
    expect(md).toContain(`cont:${items[0]!.id}`);
    expect(parseBrain(md)).toEqual(b);
  });

  test("an update that splits a note marks every extra piece as a continuation of the updated item", () => {
    const b = applyOps(emptyBrain(), [{ op: "add", section: "tasks", text: "short" }], model).brain;
    const long = `${"Queued request that is long. ".repeat(12)}Small; do it after the release.`;
    const items = applyOps(b, [{ op: "update", id: "b1", text: long }], model).brain.sections.tasks;
    expect(items.length).toBeGreaterThan(1);
    expect(items[0]!.cont).toBeUndefined();
    for (const it of items.slice(1)) expect(it.cont).toBe("b1");
  });

  test("a malformed cont token is ignored by the parser", () => {
    const md = renderBrain(sample()).replace("id:b3 ", "id:b3 cont:oops ");
    expect(parseBrain(md).sections.tasks[0]!.cont).toBeUndefined();
  });

  test("a file without the fact tokens is unchanged, and since, until and from round-trip", () => {
    const old = `<!-- claude-manager brain v1 seq:1 -->\n# Project brain\n\n## Goal\n\n- Ship <!-- id:b1 src:model at:${NOW} ses:3f2a91c0 pin by:role:coder ver:y ref:a.ts@ab12 -->\n\n## Current state\n\n## Decisions\n\n## Roadmap / next steps\n\n## Open tasks\n\n## Conventions\n\n## Don'ts\n\n## Risks\n`;
    expect(renderBrain(parseBrain(old))).toBe(old);
    const md = old.replace("ver:y ", "ver:y since:2026-12-03 until:2027-01-31 from:inbox#30 ");
    expect(parseBrain(md).sections.goal[0]).toMatchObject({ since: "2026-12-03", until: "2027-01-31", from: "inbox#30" });
    expect(renderBrain(parseBrain(md))).toBe(md);
  });

  test("empty brain round trips", () => {
    expect(parseBrain(renderBrain(emptyBrain()))).toEqual(emptyBrain());
  });

  test("hand-added bullets get fresh ids and never reuse one", () => {
    const md = `${renderBrain(sample())}\n## Risks\n\n- hand written risk\n`;
    const b = parseBrain(md);
    expect(b.sections.risks).toEqual([{ id: "b5", text: "hand written risk", src: "owner", at: "" }]);
    expect(b.seq).toBe(5);
  });
});

describe("text rules", () => {
  test("sanitize strips newlines and comment markers", () => {
    expect(sanitizeText("a\nb  <!-- id:b1 --> c")).toBe("a b id:b1 c");
    expect(sanitizeText("x <!<!---->-- y")).toBe("x y"); // stripping one marker can't leave a new one
    expect(sanitizeText("<!<!---->--")).not.toMatch(/<!--|-->/);
  });

  test("secrets are rejected", () => {
    for (const s of [
      "key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "AKIAABCDEFGHIJKLMNOP",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "password: hunter2hunter2",
      "db at postgres://admin:s3cret@db.local/app",
      "-----BEGIN RSA PRIVATE KEY-----",
      "send Authorization: Bearer abcdef1234567890abcd to the API",
    ]) {
      expect(looksSecret(s)).toBe(true);
      expect(checkText(s)).toEqual({ reason: "text looks like a secret" });
    }
    expect(looksSecret("rotate the token store next week")).toBe(false);
    expect(looksSecret("the API uses Bearer auth")).toBe(false);
    const r = applyOps(emptyBrain(), [{ op: "add", section: "state", text: "API_KEY=abcdef123456" }], owner);
    expect(r.applied).toEqual([]);
    expect(r.rejected[0]!.reason).toBe("text looks like a secret");
  });

  test("empty and over-long text is rejected", () => {
    expect(checkText("  \n ")).toEqual({ reason: "text is empty" });
    expect("reason" in checkText("x".repeat(BRAIN_CAPS.itemChars + 1))).toBe(true);
    expect(checkText("x".repeat(BRAIN_CAPS.itemChars))).toEqual({ text: "x".repeat(BRAIN_CAPS.itemChars) });
  });

  test("brainProblems flags caps, bad text and duplicate ids", () => {
    expect(brainProblems(sample())).toEqual([]);
    const b = sample();
    b.sections.goal.push({ ...b.sections.goal[0]! });
    b.sections.state.push({ id: "b9", text: "two\nlines", src: "owner", at: NOW });
    const p = brainProblems(b);
    expect(p.some((x) => x.includes("duplicate id"))).toBe(true);
    expect(p.some((x) => x.includes("line breaks"))).toBe(true);
    const full = emptyBrain();
    for (let i = 1; i <= 16; i++) full.sections.risks.push({ id: `b${i}`, text: `r${i}`, src: "owner", at: NOW });
    expect(brainProblems(full)).toEqual(["Risks has 16 items (max 15)"]);
  });
});
