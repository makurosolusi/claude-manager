import { describe, expect, test } from "bun:test";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { ASK_REASONS, type OwnerQuestion } from "../src/needs/needs.types.ts";
import { parsePick } from "../src/needs/pick.types.ts";
import { MESSAGE_DENY } from "../src/policy/message.lock.ts";
import { MANAGER_PROMPT } from "../src/roles/prompts/manager.prompt.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";

const q = (o: Partial<OwnerQuestion> = {}) => ({ id: 12, text: "Boleh saya rilis?", options: [], recommend: null, state: "open", answer: null, passed: 0, ...o }) as OwnerQuestion;

function setup(handle: (r: HostCall) => unknown) {
  const calls: HostCall[] = [];
  const tool = requestTools({ managerId: "m1", call: async (r) => { calls.push(r); return handle(r); } }).find((t) => t.name === "owner_question");
  return { calls, run: async (a: Record<string, unknown>) => { const r = await tool?.handler(a); return { error: r?.isError === true, text: r?.content[0]?.text ?? "" }; } };
}

describe("owner_question", () => {
  test("ask files it as this manager and says to say it once", async () => {
    const { calls, run } = setup(() => ({ question: q(), existing: false }));
    const r = await run({ action: "ask", question: " Boleh saya rilis? ", because: "cannot-undo", tried: "checked the notes ", recommend: "ya", options: ["Ya", "Tidak"], task: 7 });
    expect(r.error).toBe(false);
    expect(r.text).toContain("Q-12");
    expect(r.text).toContain("once");
    expect(calls).toEqual([{ verb: "questions.ask", args: { managerId: "m1", question: "Boleh saya rilis?", because: "cannot-undo", tried: "checked the notes", recommend: "ya", options: ["Ya", "Tidak"], taskId: 7 } }]);
  });

  test("the tool names the four reasons, and the host's refusal reaches the manager word for word", async () => {
    const tool = requestTools({ managerId: "m1", call: async () => ({}) }).find((t) => t.name === "owner_question")!;
    const { because, tried } = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(because!.enum).toEqual([...ASK_REASONS]);
    expect(tried).toBeDefined();
    const { calls, run } = setup(() => { throw new HostCallError("Decide it yourself.", 400); });
    expect(await run({ action: "ask", question: "Which colour?" })).toEqual({ error: true, text: "owner_question failed: Decide it yourself." });
    // Left out by a manager whose tool knows the fields: they go along empty, so the host can tell it from an older tool.
    expect(JSON.parse(JSON.stringify(calls))).toEqual([{ verb: "questions.ask", args: { managerId: "m1", question: "Which colour?", because: "", tried: "" } }]);
  });

  test("a question that is there already is named, with his answer when he gave one", async () => {
    expect((await setup(() => ({ question: q(), existing: true })).run({ action: "ask", question: "Rilis?" })).text).toContain('already open as Q-12 "Boleh saya rilis?"');
    expect((await setup(() => ({ question: q({ state: "answered", answer: "yes" }), existing: true })).run({ action: "ask", question: "Rilis?" })).text).toContain("answered: yes");
  });

  test("close needs a number and a reason; list shows what is open", async () => {
    const { calls, run } = setup((r) => (r.verb === "questions.list" ? { items: [q({ recommend: "ya", passed: 1 })] } : { question: q({ state: "closed" }) }));
    expect((await run({ action: "close", id: 12 })).error).toBe(true);
    expect((await run({ action: "close", why: "x" })).error).toBe(true);
    expect(calls).toEqual([]);
    expect((await run({ action: "close", id: 12, why: "he said yes" })).text).toBe("Closed Q-12.");
    expect(calls).toEqual([{ verb: "questions.close", args: { managerId: "m1", id: 12, why: "he said yes" } }]);
    expect((await run({ action: "list" })).text).toContain('Q-12 "Boleh saya rilis?"');
    expect((await setup(() => ({ items: [] })).run({ action: "list" })).text).toBe("No open questions.");
  });

  test("bad fields never reach the host; a refusal and a stopped host are tool errors", async () => {
    const { calls, run } = setup(() => ({}));
    for (const a of [{}, { action: "answer", id: 12 }, { action: "ask" }, { action: "ask", question: "x", options: "a" }, { action: "ask", question: "x", task: 1.5 }]) expect([a, (await run(a)).error]).toEqual([a, true]);
    expect(calls).toEqual([]);
    expect(await setup(() => { throw new HostCallError("10 questions are open", 409); }).run({ action: "ask", question: "x" })).toEqual({ error: true, text: "owner_question failed: 10 questions are open" });
    expect((await setup(() => { throw new Error("ECONNREFUSED"); }).run({ action: "ask", question: "x" })).text).toContain("not reachable");
  });

  test("a choice with pictures returns one line the chat draws, short enough not to be cut", async () => {
    const options = ["a", "b", "c", "d"].map((c) => `${c}${'"'.repeat(59)}`);
    const pictures = ["a", "b", "c", "d"].map((c) => `/tmp/${"long-folder/".repeat(10)}pick-${c}.webp`);
    const { calls, run } = setup(() => ({ question: q({ text: '"'.repeat(300), options, pictures, recommend: '"'.repeat(80) }), existing: false }));
    const r = await run({ action: "ask", question: "Which design?", options, pictures: ["/a.png", "/b.png", "/c.png", "/d.png"] });
    expect(calls[0]!.args).toMatchObject({ pictures: ["/a.png", "/b.png", "/c.png", "/d.png"] });
    expect(r.text.length).toBeLessThan(2048);
    expect(r.text).not.toContain("\n");
    const pick = parsePick(r.text)!;
    expect(pick.cmPick).toBe(12);
    expect(pick.options).toEqual(options.map((label, i) => ({ label, file: pictures[i]! })));
    expect(pick.question).toEndWith("…");
  });

  test("a short choice keeps its question whole; pictures that are no paths never reach the host", async () => {
    const question = q({ options: ["Cards", "Table"], pictures: ["/p/a.webp", "/p/b.webp"] });
    const { calls, run } = setup(() => ({ question, existing: false }));
    expect((await run({ action: "ask", question: "Which?", pictures: [1, 2] })).error).toBe(true);
    expect(calls).toEqual([]);
    const pick = parsePick((await run({ action: "ask", question: "Which?" })).text)!;
    expect([pick.question, pick.recommend]).toEqual(["Boleh saya rilis?", undefined]);
    expect([parsePick("Filed as Q-12"), parsePick('{"cmPick":12'), parsePick(undefined)]).toEqual([null, null, null]);
  });

  test("a place goes to the host as given, so the host can refuse a bad one; the line that comes back stays as it was", async () => {
    const { calls, run } = setup(() => ({ question: q({ place: "#/workspace?card=telegram" }), existing: false }));
    const plain = await setup(() => ({ question: q(), existing: false })).run({ action: "ask", question: "Works?" });
    expect(await run({ action: "ask", question: "Works?", place: "#/workspace?card=telegram" })).toEqual(plain);
    await run({ action: "ask", question: "Works?", place: 7 });
    await run({ action: "ask", question: "Works?" });
    expect(calls.map((c) => ("place" in c.args ? c.args.place : "none") as unknown)).toEqual(["#/workspace?card=telegram", 7, "none"]);
  });

  test("is shut in a message turn", () => {
    expect(MESSAGE_DENY.some((d) => "mcp__cm__owner_question".startsWith(d.slice(0, -1)))).toBe(true);
  });
});

test("the manager prompt: file once, say once, never list again, an answer settles that question only", () => {
  expect(MANAGER_PROMPT).toContain("file it once with `owner_question`");
  expect(MANAGER_PROMPT).toContain("Never list open questions again");
  expect(MANAGER_PROMPT).toContain("`Owner answered Q-n` settles that question only");
});
