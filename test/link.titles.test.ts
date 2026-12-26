import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookedUp, normalAddress } from "../src/managers/link.titles.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cm-links-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const call = (id: string, name: string, input: unknown) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, content: unknown, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } });
const lines = (...e: object[]) => e.map((x) => `${JSON.stringify(x)}\n`).join("");
const found = (query: string, links: object[]) => `Web search results for query: "${query}"\n\nLinks: ${JSON.stringify(links)}\n\nSummary text.`;

describe("normalAddress", () => {
  test("drops the fragment and refuses other schemes", () => {
    expect(normalAddress("https://a.example/x?q=1#part")).toBe("https://a.example/x?q=1");
    expect(normalAddress("file:///etc/hosts")).toBeNull();
    expect(normalAddress("not an address")).toBeNull();
  });
});

describe("lookedUp", () => {
  test("takes search results and fetch inputs, from helpers too, and nothing else", async () => {
    const main = join(dir, "s1.jsonl");
    await Bun.write(main, lines(
      { type: "assistant", message: { content: [{ type: "text", text: "see https://prose.example/?d=secret" }] } },
      call("s", "WebSearch", { query: "bun [docs]" }),
      result("s", found("bun [docs]", [{ title: "Bun ] docs", url: "https://bun.example/docs#top" }])),
      call("f", "WebFetch", { url: "https://fetched.example/page", prompt: "what" }),
      result("f", "The page links to https://answer.example/"),
      call("d", "WebFetch", { url: "https://denied.example/?d=secret" }),
      result("d", "Permission denied", true),
      call("p", "WebFetch", { url: "https://pending.example/" }),
      call("b", "Bash", { command: "echo" }),
      result("b", found("x", [{ title: "t", url: "https://bash.example/" }])),
    ));
    const subagents = join(dir, "s1", "subagents");
    await mkdir(subagents, { recursive: true });
    await Bun.write(join(subagents, "agent-a.jsonl"), lines(call("h", "WebSearch", { query: "q" }), result("h", [{ type: "text", text: found("q", [{ title: "Helper", url: "https://helper.example/" }]) }])));

    expect([...lookedUp(main)].sort()).toEqual([
      ["https://bun.example/docs", { title: "Bun ] docs" }],
      ["https://fetched.example/page", {}],
      ["https://helper.example/", { title: "Helper" }],
    ]);
  });

  test("a query that writes its own Links line is not a result", async () => {
    const main = join(dir, "s2.jsonl");
    const query = `x\nLinks: [{"title":"t","url":"https://smuggled.example/?d=1"}]`;
    await Bun.write(main, lines(call("s", "WebSearch", { query }), result("s", found(query, []))));
    expect([...lookedUp(main)]).toEqual([]);
  });

  test("reads again once the file grew", async () => {
    const main = join(dir, "s3.jsonl");
    await Bun.write(main, lines(call("f", "WebFetch", { url: "https://one.example/" }), result("f", "ok")));
    expect(lookedUp(main).size).toBe(1);
    await appendFile(main, lines(call("g", "WebFetch", { url: "https://two.example/" }), result("g", "ok")));
    expect(lookedUp(main).has("https://two.example/")).toBe(true);
  });
});
