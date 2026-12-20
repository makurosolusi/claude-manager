import { describe, expect, test } from "bun:test";
import { translateStream } from "../src/gateway/gateway.stream.ts";

const FIXTURES = `${import.meta.dir}/fixtures/openai-sse`;
const MODEL = "claude-opus-5-5";

interface Ev { event: string; data: Record<string, unknown> }

function parse(text: string): Ev[] {
  return text
    .split("\n\n")
    .filter((s) => s.trim())
    .map((s) => {
      const [ev, data] = s.split("\n");
      return { event: ev!.slice("event: ".length), data: JSON.parse(data!.slice("data: ".length)) };
    });
}

/** The fixture as an upstream body, cut into small pieces so lines split across chunks. */
function fixture(name: string, piece = 17): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(c) {
      const bytes = new Uint8Array(await Bun.file(`${FIXTURES}/${name}`).arrayBuffer());
      for (let i = 0; i < bytes.length; i += piece) c.enqueue(bytes.slice(i, i + piece));
      c.close();
    },
  });
}

async function run(up: ReadableStream<Uint8Array>, toolNames = new Map<string, string>()): Promise<Ev[]> {
  return parse(await new Response(translateStream(up, { model: MODEL, toolNames })).text());
}

describe("translateStream", () => {
  test("text: one text block, then message_delta and the final message_stop", async () => {
    const evs = await run(fixture("text.sse"));
    expect(evs.map((e) => e.event)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    const start = evs[0]!.data.message as Record<string, unknown>;
    expect(start).toMatchObject({ role: "assistant", model: MODEL, content: [], usage: { input_tokens: 0 } });
    expect(String(start.id)).toMatch(/^msg_/);
    expect(evs[1]!.data).toEqual({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    const text = evs.filter((e) => e.event === "content_block_delta").map((e) => (e.data.delta as { text: string }).text);
    expect(text.join("")).toBe("Hello, world");
    expect(evs[5]!.data.delta).toEqual({ stop_reason: "end_turn", stop_sequence: null });
  });

  test("two parallel tool calls: each its own block, closed before the next opens, names mapped back", async () => {
    const evs = await run(fixture("tools-parallel.sse"), new Map([["mcp_x_2f3c9a1b", "mcp/x"]]));
    const starts = evs.filter((e) => e.event === "content_block_start").map((e) => e.data);
    expect(starts).toEqual([
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call_a", name: "Read", input: {} } },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "call_b", name: "mcp/x", input: {} } },
    ]);
    // Blocks strictly nest: start i, deltas for i, stop i.
    let open: number | null = null;
    for (const e of evs) {
      const i = e.data.index as number;
      if (e.event === "content_block_start") (expect(open).toBeNull(), (open = i));
      if (e.event === "content_block_delta") expect(i).toBe(open!);
      if (e.event === "content_block_stop") (expect(i).toBe(open!), (open = null));
    }
    const json = (i: number) =>
      evs
        .filter((e) => e.event === "content_block_delta" && e.data.index === i)
        .map((e) => (e.data.delta as { partial_json: string }).partial_json)
        .join("");
    expect(JSON.parse(json(1))).toEqual({ path: "a.ts" });
    expect(JSON.parse(json(2))).toEqual({ q: 1 });
    expect(evs.at(-2)!.data.delta).toEqual({ stop_reason: "tool_use", stop_sequence: null });
    expect(evs.at(-1)!.event).toBe("message_stop");
  });

  test("usage from the final chunk lands in message_delta, cached tokens split out", async () => {
    const evs = await run(fixture("usage.sse"));
    const delta = evs.find((e) => e.event === "message_delta")!.data;
    expect(delta.delta).toEqual({ stop_reason: "max_tokens", stop_sequence: null });
    expect(delta.usage).toEqual({ input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 100 });
  });

  test("an error chunk mid-stream becomes an error event with fixed text and no message_stop", async () => {
    const evs = await run(fixture("error-midstream.sse"));
    const last = evs.at(-1)!;
    expect(last.event).toBe("error");
    expect(last.data).toEqual({ type: "error", error: { type: "api_error", message: "OpenAI-type upstream stream failed" } });
    expect(JSON.stringify(evs)).not.toContain("secret upstream detail");
    expect(evs.some((e) => e.event === "message_stop")).toBe(false);
  });

  test("an overloaded error chunk maps to overloaded_error", async () => {
    const up = new Response('data: {"error":{"code":503,"message":"busy"}}\n\n').body!;
    expect((await run(up)).at(-1)!.data.error).toMatchObject({ type: "overloaded_error" });
  });

  test("a broken upstream body, or one that ends without a finish, becomes an api_error event", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
        c.error(new Error("socket reset"));
      },
    });
    expect((await run(broken)).at(-1)!.data.error).toMatchObject({ type: "api_error" });
    const truncated = new Response('data: {"choices":[{"delta":{"content":"a"}}]}\n\n').body!;
    expect((await run(truncated)).at(-1)!.event).toBe("error");
  });

  test("a finish without [DONE] still completes the message", async () => {
    const up = new Response('data: {"choices":[{"delta":{"content":"a"},"finish_reason":"stop"}]}\n\n').body!;
    expect((await run(up)).at(-1)!.event).toBe("message_stop");
  });

  test("pings while the upstream is silent, then carries on", async () => {
    let push!: (s: string) => void;
    let close!: () => void;
    const up = new ReadableStream<Uint8Array>({
      start(c) {
        push = (s) => c.enqueue(new TextEncoder().encode(s));
        close = () => c.close();
      },
    });
    const reader = translateStream(up, { model: MODEL, toolNames: new Map(), pingMs: 5 }).getReader();
    const dec = new TextDecoder();
    let seen = "";
    while (!seen.includes("event: ping")) seen += dec.decode((await reader.read()).value);
    push(fixtureText);
    close();
    for (let r = await reader.read(); !r.done; r = await reader.read()) seen += dec.decode(r.value);
    const evs = parse(seen);
    expect(evs.filter((e) => e.event === "ping")[0]!.data).toEqual({ type: "ping" });
    expect(evs.at(-1)!.event).toBe("message_stop");
  });

  test("cancelling the output cancels the upstream", async () => {
    let cancelled = false;
    const up = new ReadableStream<Uint8Array>({ cancel: () => void (cancelled = true) });
    const reader = translateStream(up, { model: MODEL, toolNames: new Map(), pingMs: 5 }).getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toBe(true);
  });
});

// Real gpt-5.4-mini streams from an OpenAI-type proxy (ids, timestamps and host scrubbed).
describe("translateStream on recorded provider output", () => {
  const input = (evs: Ev[], i: number) =>
    JSON.parse(evs.filter((e) => e.event === "content_block_delta" && e.data.index === i).map((e) => (e.data.delta as { partial_json: string }).partial_json).join(""));
  const final = (evs: Ev[]) => evs.find((e) => e.event === "message_delta")!.data;

  test("text reply", async () => {
    const evs = await run(fixture("recorded-text.sse"));
    const text = evs.filter((e) => e.event === "content_block_delta").map((e) => (e.data.delta as { text: string }).text);
    expect(text.join("")).toBe("Hello, world");
    expect(final(evs)).toMatchObject({ delta: { stop_reason: "end_turn" }, usage: { input_tokens: 13, output_tokens: 6 } });
    expect(evs.at(-1)!.event).toBe("message_stop");
  });

  test("one tool call", async () => {
    const evs = await run(fixture("recorded-tool-call.sse"));
    const starts = evs.filter((e) => e.event === "content_block_start").map((e) => e.data.content_block);
    expect(starts).toEqual([{ type: "tool_use", id: "call_rec002", name: "get_weather", input: {} }]);
    expect(input(evs, 0)).toEqual({ city: "Paris" });
    expect(final(evs)).toMatchObject({ delta: { stop_reason: "tool_use" }, usage: { input_tokens: 134, output_tokens: 17 } });
  });

  test("parallel tool calls: one block each, in order, each closed before the next", async () => {
    const evs = await run(fixture("recorded-tools-parallel.sse"));
    const starts = evs.filter((e) => e.event === "content_block_start").map((e) => e.data.content_block as { id: string; name: string });
    expect(starts.map((s) => [s.id, s.name])).toEqual([["call_rec002", "get_weather"], ["call_rec003", "get_weather"]]);
    expect([input(evs, 0), input(evs, 1)]).toEqual([{ city: "Paris" }, { city: "Tokyo" }]);
    const order = evs.filter((e) => e.event.startsWith("content_block_") && e.event !== "content_block_delta").map((e) => `${e.event}:${e.data.index}`);
    expect(order).toEqual(["content_block_start:0", "content_block_stop:0", "content_block_start:1", "content_block_stop:1"]);
    expect(final(evs)).toMatchObject({ delta: { stop_reason: "tool_use" }, usage: { input_tokens: 141, output_tokens: 47 } });
  });
});

const sse = (...chunks: unknown[]): ReadableStream<Uint8Array> =>
  new Response(chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("")).body!;
const tc = (index: number, f: { id?: string; name?: string; arguments?: string }) => ({
  choices: [{ delta: { tool_calls: [{ index, ...(f.id ? { id: f.id } : {}), function: { name: f.name, arguments: f.arguments } }] } }],
});

describe("translateStream buffered tools", () => {
  const input = (evs: Ev[], i: number) =>
    JSON.parse(evs.filter((e) => e.event === "content_block_delta" && e.data.index === i).map((e) => (e.data.delta as { partial_json: string }).partial_json).join(""));

  test("interleaved parallel tool chunks (0,1,0,1) give complete inputs, one block each", async () => {
    const evs = await run(
      sse(
        tc(0, { id: "a", name: "Read", arguments: '{"path":' }),
        tc(1, { id: "b", name: "Bash", arguments: '{"cmd":' }),
        tc(0, { arguments: '"a.ts"}' }),
        tc(1, { arguments: '"ls"}' }),
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        "[DONE]",
      ),
    );
    const order = evs.filter((e) => e.event.startsWith("content_block_")).map((e) => `${e.event}:${e.data.index}`);
    expect(order).toEqual([
      "content_block_start:0", "content_block_delta:0", "content_block_stop:0",
      "content_block_start:1", "content_block_delta:1", "content_block_stop:1",
    ]);
    expect([input(evs, 0), input(evs, 1)]).toEqual([{ path: "a.ts" }, { cmd: "ls" }]);
  });

  test("invalid arguments become _raw; a nameless call is skipped", async () => {
    const evs = await run(sse(tc(0, { id: "a", name: "Read", arguments: "{oops" }), tc(1, { arguments: "{}" }), { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, "[DONE]"));
    expect(evs.filter((e) => e.event === "content_block_start")).toHaveLength(1);
    expect(input(evs, 0)).toEqual({ _raw: "{oops" });
  });

  test("onDone: ok with usage once; failure discards buffered tools", async () => {
    const seen: unknown[] = [];
    const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
    await new Response(
      translateStream(sse(tc(0, { id: "a", name: "Read", arguments: "{}" }), { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage }, "[DONE]"), {
        model: MODEL, toolNames: new Map(), onDone: (r) => seen.push(r),
      }),
    ).text();
    expect(seen).toEqual([{ ok: true, usage }]);

    const bad: unknown[] = [];
    const evs = parse(
      await new Response(
        translateStream(sse(tc(0, { id: "a", name: "Read", arguments: "{}" }), { error: { type: "overloaded_error" } }), {
          model: MODEL, toolNames: new Map(), onDone: (r) => bad.push(r),
        }),
      ).text(),
    );
    expect(bad).toEqual([{ ok: false, kind: "overloaded" }]);
    expect(evs.some((e) => e.event === "content_block_start")).toBe(false);
  });

  test("an onDone that throws still yields a clean stream, and runs once", async () => {
    let calls = 0;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const evs = parse(
        await new Response(
          translateStream(sse(tc(0, { id: "a", name: "Read", arguments: "{}" }), "[DONE]"), {
            model: MODEL, toolNames: new Map(), onDone: () => { calls++; throw new Error("boom"); },
          }),
        ).text(),
      );
      expect(evs.at(-1)?.event).toBe("message_stop");
      expect(evs.some((e) => e.event === "error")).toBe(false);
      expect(calls).toBe(1);
    } finally {
      console.warn = warn;
    }
  });
});

const fixtureText = await Bun.file(`${FIXTURES}/text.sse`).text();
