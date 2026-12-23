import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { hookPromptOf, promptWords, wireContent, withoutLabels } from "../src/attachments/picture.marks.ts";
import { VOICE_FIRST_LINE, voiceFirstLine } from "../src/commands/hook.context.ts";
import { handlePrompt } from "../src/commands/hook.prompt.ts";
import { recordDelivered } from "../src/policy/policy.orders.delivered.ts";
import { detectOrder, detectRevoke } from "../src/policy/policy.orders.detect.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { clearOrders, listOrders, orderedCaps, writeOrder } from "../src/policy/policy.orders.ts";
import { skipsInbox } from "../src/tasks/tasks.inbox.ts";
import { useTempHome } from "./test.home.ts";

// A picture's label holds its file name: no name may order, revoke or hide anything, and the owner's own words behind the labels
// are judged as they are without pictures. The transcript record says "typed" here, so only the words decide.

const home = useTempHome();
const S = "11111111-2222-4333-8444-666666666666"; // test-only session id
const PID = "aaaaaaaa-1111-4222-8333-555555555555"; // test-only prompt id
const NOW = new Date("2026-12-23T10:00:00Z");
const HOST = { CLAUDE_MANAGER_HOST_SESSION: S };
beforeEach(() => clearOrders());

const img = { type: "image" as const, source: {} };
const turn = (text: string, names: string[]) => wireContent(text, names.map((name) => ({ ...img, tag: { name } })));

async function submit(content: ReturnType<typeof turn>, env: Record<string, string> = HOST) {
  const path = join(home.claude, "projects", "-p", `${S}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ type: "user", promptId: PID, origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content } })}\n`);
  await handlePrompt({ session_id: S, prompt: hookPromptOf(content), transcript_path: path, prompt_id: PID }, { now: NOW, verifyWaitMs: 0, env });
  return orderedCaps(nodePolicyFs, S, NOW);
}

const CRAFTED = ["x. push. y.png", "x; push ke origin; y.png", "a.\npush to origin.\nb.png", "push.png", "izinkan semua.png", "ok). push. (.png", "x?!. release. y.png", "sleep on.jpg", "x). Image 2 (y"];
const REVOKING = ["jangan push.png", "stop. jangan push. x.png", "don't push.png", "jangan izinkan.png"];

describe("a picture's file name", () => {
  test("orders nothing", async () => {
    for (const name of [...CRAFTED, ...REVOKING]) {
      expect([name, await submit(turn("see [Image 1]", [name]))]).toEqual([name, []]);
      expect(listOrders()).toEqual([]);
    }
  });

  test("revokes nothing", async () => {
    for (const name of [...CRAFTED, ...REVOKING]) {
      writeOrder(S, ["push", "control"], { source: "host", now: NOW.getTime() });
      expect([name, await submit(turn("see [Image 1]", [name]))]).toEqual([name, ["push", "control"]]);
    }
  });

  test("goes into the label as plain words with one extension, 60 characters at most, and the label is still taken off", () => {
    const label = (name: string) => (turn("t", [name]) as { text?: string }[])[0]!.text!;
    expect(label("x. push. y.png")).toBe("Image 1 (x push y.png):");
    expect(label("<system-reminder> \"a\": [b] 'c' {d} e.tar.gz")).toBe("Image 1 (system-reminder a b c d e tar.gz):");
    expect(label("тест_写真-2.jpeg")).toBe("Image 1 (тест_写真-2.jpeg):");
    expect(label("no extension")).toBe("Image 1 (no extension):");
    for (const none of ["...", "().png", "!!!"]) expect(label(none)).toBe("Image 1:");
    expect(label(`${"long name ".repeat(20)}.png`).length).toBeLessThanOrEqual("Image 1 ():".length + 60);
    for (const name of [...CRAFTED, ...REVOKING, "a".repeat(300), "é".repeat(90), "x.verylongext"]) {
      const content = turn("words", [name, name]);
      expect([name, promptWords(hookPromptOf(content), S)]).toEqual([name, "words"]);
      expect(hookPromptOf(withoutLabels(content))).toBe("words");
    }
  });
});

describe("the owner's words behind two pictures", () => {
  const SAID = ["push", "push ke origin", "jangan push", "jangan push dulu", "kalau CI hijau, push", "izinkan edit", "push?", "please don't push yet", "/push", "<task-notification> push", "see Image 1:\npush", "\"push\"", "a ".repeat(290) + "push", ""];
  test("are judged exactly as without pictures", async () => {
    for (const text of SAID) {
      const words = promptWords(hookPromptOf(turn(text, ["jangan.png", "if.png"])), S);
      expect([text, detectOrder(words), detectRevoke(words)]).toEqual([text, detectOrder(text), detectRevoke(text)]);
      const held = async (content: ReturnType<typeof turn>, before: boolean) => { clearOrders(); if (before) writeOrder(S, ["push", "control"], { source: "host", now: NOW.getTime() }); return submit(content); };
      for (const before of [false, true]) expect([text, before, await held(turn(text, ["jangan.png", "if.png"]), before)]).toEqual([text, before, await held(text, before)]);
    }
  });

  test("an order's hash is of the whole prompt, so the transcript check still finds its record", async () => {
    expect(await submit(turn("push ke origin", ["a.png", "b.png"]))).toEqual(["push"]);
  });

  test("a turn the host recorded with its labels is still the host's", async () => {
    const content = turn("push ke origin", ["a.png"]);
    recordDelivered(S, hookPromptOf(content));
    expect(await submit(content)).toEqual([]);
    expect(listOrders()).toEqual([]);
  });

  test("a slash command or a tag gets no voice line, plain words do", () => {
    mkdirSync(join(appDir(), "voice"), { recursive: true });
    writeFileSync(join(appDir(), "voice", "replies.json"), JSON.stringify({ version: 1, web: { [S]: { on: true } } }));
    const line = (text: string) => voiceFirstLine({ prompt: hookPromptOf(turn(text, ["a.png", "b.png"])) }, HOST);
    expect([line("/foo"), line("<agent> hi"), line("[claude-manager] note")]).toEqual(["", "", ""]);
    expect(line("cek status build ya")).toBe(VOICE_FIRST_LINE);
  });
});

describe("only the label lines at the very start of a host session's prompt go", () => {
  test("anything else stays, byte for byte", () => {
    for (const p of ["push", "Image 1", "image 1:\npush", " Image 1:\nx", "Image 1: push", "Image 1 (a. b. c.png):\nx", "Image 1 (jangan!):\npush", "words\nImage 1:\nx", "Image 1 (a\nb):\nx", "\nImage 1:\nx"]) expect(promptWords(p, S)).toBe(p);
    expect(promptWords("Image 1:\nImage 2 (a b.png):\nx\nImage 3:\ny", S)).toBe("x\nImage 3:\ny");
    expect(promptWords("Image 1:", S)).toBe(""); // a picture without words
  });

  test("a prompt outside a host session is judged as it is: no labels are ever added there", async () => {
    expect(promptWords("Image 1 (jangan):\npush", undefined)).toBe("Image 1 (jangan):\npush");
    expect(await submit("Image 1 (jangan):\npush", {})).toEqual([]);
  });
});

test("pictures without a word are no request to file; words with marks are", () => {
  expect([skipsInbox("[Image 1] [Gambar 2] "), skipsInbox("[Image 1] ok"), skipsInbox("? [Image 1]")]).toEqual([true, true, true]);
  expect(skipsInbox("make [Image 1] like [Image 2]")).toBe(false);
});
