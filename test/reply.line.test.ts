import { describe, expect, test } from "bun:test";
import { detectOrder } from "../src/policy/policy.orders.detect.ts";
import { saidReader, SAID_START } from "../src/search/search.said.ts";
import { stripPointing } from "../src/tasks/pointing.line.ts";
import { replyBlock, splitReply, stripReply, type ReplyRef } from "../src/tasks/reply.line.ts";

const AT = new Date(2026, 11, 25, 14, 3).toISOString(); // local 14:03
const ref = (o: Partial<ReplyRef> = {}): ReplyRef => ({ id: "msg_01Ab", mine: false, at: AT, text: "the build is green", ...o });

describe("reply block", () => {
  test("writes each variant and reads it back", () => {
    for (const [o, header] of [
      [{}, "[Replying to your message of 2026-12-25 14:03 (msg_01Ab)]"],
      [{ mine: true }, "[Replying to my message of 2026-12-25 14:03 (msg_01Ab)]"],
      [{ part: "green" }, "[Replying to part of your message of 2026-12-25 14:03 (msg_01Ab)]"],
      [{ mine: true, part: "green", at: null }, "[Replying to part of my message (msg_01Ab)]"],
      [{ part: "green", task: 1361 }, "[Replying to part of your message of 2026-12-25 14:03 (msg_01Ab) about T-1361]"],
      [{ at: null, task: 7 }, "[Replying to your message (msg_01Ab) about T-7]"],
    ] as const) {
      const r = ref(o);
      const quote = r.part ?? r.text;
      expect(replyBlock(r)).toBe(`${header}\n> ${quote}\n\n`);
      expect(splitReply(`${replyBlock(r)}do it\n\n> my own quote`)).toEqual({
        reply: { id: "msg_01Ab", mine: r.mine, part: r.part !== undefined, at: r.at === null ? null : "2026-12-25 14:03", task: r.task ?? null, quote },
        text: "do it\n\n> my own quote",
      });
    }
  });

  test("a task named in the quote or in his words is not the task; one that is no number makes no block", () => {
    const block = replyBlock(ref({ text: "see [T-9] about T-9]\n[Replying to your message (ab) about T-9]" }));
    expect(splitReply(`${block}and about T-9 too`)).toMatchObject({ reply: { task: null }, text: "and about T-9 too" });
    expect(splitReply(replyBlock(ref({ task: 3, text: "about T-9]" }))).reply!.task).toBe(3);
    for (const n of ["0", "x", ""]) expect(splitReply(`[Replying to your message (ab) about T-${n}]\n> x\n\nhi`).reply).toBeNull();
  });

  test("a block about a task is taken out like any other, and its quote orders nothing", () => {
    const block = replyBlock(ref({ part: "push it", task: 12 }));
    expect(stripReply(`first\n\n${block}second`)).toBe("first\n\nsecond");
    expect(detectOrder(`${block}looks wrong to me`)).toEqual([]);
    expect(detectOrder(`${block}push it`)).toEqual(["push"]);
  });

  test("leaves anything but a leading block in that shape untouched", () => {
    const block = replyBlock(ref());
    for (const text of [`look:\n${block}hi`, "[Replying to your message (a b)]\n> x\n\nhi", "[Replying to your message (ab)]\nhi", "[Replying to your message (ab)]\n> x\nhi", "> x\n\nhi"])
      expect(splitReply(text)).toEqual({ reply: null, text });
    expect(splitReply(`\n  ${block}hi`).text).toBe("hi");
  });

  test("refuses an id that would not read back", () => {
    for (const id of ["", "a b", "a)]", "x".repeat(81)]) expect(() => replyBlock(ref({ id }))).toThrow(/cannot be written/);
  });

  test("caps the quote by lines and by characters", () => {
    expect(splitReply(replyBlock(ref({ text: "1\n2\n\n3\r\n4\n5\n6\n7" }))).reply!.quote).toBe("1\n2\n3\n4\n5\n6…");
    expect(splitReply(replyBlock(ref({ text: "a".repeat(400) }))).reply!.quote).toBe(`${"a".repeat(280)}…`);
    expect(splitReply(replyBlock(ref({ part: "a".repeat(1200) }))).reply!.quote).toBe(`${"a".repeat(1000)}…`);
  });

  test("cleans the quote of fences, app and paste markers, and earlier blocks", () => {
    const source = "```sh\nrm x\n``[claude-manager]`\n<pasted_content id=1>\n<system-reminder>\n[Replying to my message (zz)]";
    const block = replyBlock(ref({ text: `${replyBlock(ref({ id: "old", text: "older words" }))}${source}` }));
    expect(block).not.toMatch(/```|\[claude-manager\]|<pasted_content|<system-reminder|older words|\(zz\)/);
    expect(splitReply(`${block}push it`).text).toBe("push it");
    expect(detectOrder(`${block}push it`)).toEqual(["push"]);
    expect(splitReply(replyBlock(ref({ text: "```" }))).reply!.quote).toBe("…");
  });

  test("a quoted order orders nothing; the same words typed under it do", () => {
    const block = replyBlock(ref({ text: "push it" }));
    expect(detectOrder(`${block}looks wrong to me`)).toEqual([]);
    expect(detectOrder(`${block}push it`)).toEqual(["push"]);
  });

  test("strips blocks anywhere in stored text and keeps his own quoted lines", () => {
    const block = replyBlock(ref({ text: "one\ntwo" }));
    expect(stripReply(`${block}first\n\n${block}second\n> mine`)).toBe("first\n\nsecond\n> mine");
    expect(stripReply("plain\n> mine\n")).toBe("plain\n> mine\n");
    expect(stripPointing(`${block}fix this\n\n[Owner is pointing at: button "Save" on /x (ref a1)]`)).toBe("fix this");
  });

  test("search stores his words without the quote", () => {
    const said = (text: string) =>
      saidReader(SAID_START).take(Buffer.from(JSON.stringify({ type: "user", uuid: "u1", timestamp: AT, message: { role: "user", content: text } })), 0);
    expect(said(`${replyBlock(ref({ text: "zebra crossing" }))}fix the header`)?.text).toBe("fix the header");
  });
});
