import type { AnthropicErrorType, OpenAIStreamChunk, OpenAIUsage } from "./gateway.types.ts";
import { newId, originalToolName, stopReasonOf, toolInputOf, usageOf } from "./gateway.response.ts";

// OpenAI chat/completions SSE -> Anthropic Messages SSE (plan §4 "Streaming"). One content block is open at a time;
// tool calls are buffered per OpenAI `index` and emitted whole at the end (providers interleave their chunks). Upstream error text is never forwarded.

/** Ping interval while the upstream is silent (Anthropic's own streams ping about this often). */
export const PING_MS = 10_000;
const STREAM_FAILED = "OpenAI-type upstream stream failed";
const STREAM_OVERLOADED = "OpenAI-type upstream is overloaded";
const OVERLOADED = /overload|503|529/i;

export interface TranslateStreamOptions {
  /** The provider model that serves the call; message_start names it. */
  model: string;
  /** Safe tool name -> original, from `toOpenAI`. */
  toolNames: Map<string, string>;
  /** Ping interval in ms (default `PING_MS`). */
  pingMs?: number;
  /** Called once when the stream ends: the final usage on success, or the failure kind. */
  onDone?: (r: { ok: true; usage: OpenAIUsage | null } | { ok: false; kind: "stream" | "overloaded" }) => void;
}

interface ToolState { id: string; name: string; args: string }

/** Wraps an upstream chat/completions SSE body as an Anthropic SSE body. Cancelling the result cancels `up`. */
export function translateStream(up: ReadableStream<Uint8Array>, o: TranslateStreamOptions): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const reader = up.getReader();
  const pingMs = o.pingMs ?? PING_MS;
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  let nextBlock = 0;
  let open = false; // a text block is open
  const tools = new Map<number, ToolState>();
  let finish: string | null = null;
  let usage: OpenAIUsage | null = null;

  const send = (event: string, data: unknown): void => {
    if (!done) ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  };
  const armPing = (): void => {
    clearTimeout(timer);
    if (!done) timer = setTimeout(() => (send("ping", { type: "ping" }), armPing()), pingMs);
  };
  const end = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    ctrl.close();
  };
  /** Reports the outcome after the stream is closed; a throwing observer never breaks the stream. */
  const report = (r: Parameters<NonNullable<typeof o.onDone>>[0]): void => {
    try {
      o.onDone?.(r);
    } catch (err) {
      console.warn(`gateway: stream onDone failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const closeBlock =(): void => {
    if (!open) return;
    send("content_block_stop", { type: "content_block_stop", index: nextBlock - 1 });
    open = false;
  };
  const fail = (type: AnthropicErrorType): void => {
    tools.clear();
    const wasDone = done;
    send("error", { type: "error", error: { type, message: type === "overloaded_error" ? STREAM_OVERLOADED : STREAM_FAILED } });
    end();
    if (!wasDone) report({ ok: false, kind: type === "overloaded_error" ? "overloaded" : "stream" });
    reader.cancel().catch(() => undefined);
  };

  const onText = (text: string): void => {
    if (!open) {
      send("content_block_start", { type: "content_block_start", index: nextBlock++, content_block: { type: "text", text: "" } });
      open = true;
    }
    send("content_block_delta", { type: "content_block_delta", index: nextBlock - 1, delta: { type: "text_delta", text } });
  };
  const onTool = (d: NonNullable<NonNullable<OpenAIStreamChunk["choices"]>[number]["delta"]>["tool_calls"]): void => {
    for (const c of d ?? []) {
      const index = c.index ?? 0;
      const t = tools.get(index) ?? { id: "", name: "", args: "" };
      tools.set(index, t);
      if (c.id) t.id = c.id;
      if (c.function?.name && !t.name) t.name = c.function.name;
      t.args += c.function?.arguments ?? "";
    }
  };
  /** Emits each buffered tool call whole, in ascending index; a call without a name is skipped. */
  const emitTools = (): void => {
    for (const [, t] of [...tools].sort((x, y) => x[0] - y[0])) {
      if (!t.name) continue;
      const block = nextBlock++;
      const content_block = { type: "tool_use", id: t.id || newId("toolu"), name: originalToolName(t.name, o.toolNames), input: {} };
      send("content_block_start", { type: "content_block_start", index: block, content_block });
      const partial_json = JSON.stringify(toolInputOf(t.args));
      send("content_block_delta", { type: "content_block_delta", index: block, delta: { type: "input_json_delta", partial_json } });
      send("content_block_stop", { type: "content_block_stop", index: block });
    }
    tools.clear();
  };
  const finishMessage = (): void => {
    closeBlock();
    emitTools();
    const u = usageOf(usage);
    send("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReasonOf(finish), stop_sequence: null },
      usage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_read_input_tokens: u.cache_read_input_tokens },
    });
    send("message_stop", { type: "message_stop" });
    const wasDone = done;
    end();
    if (!wasDone) report({ ok: true, usage });
  };

  /** One `data:` payload; returns true when the stream is over. */
  const onData = (payload: string): boolean => {
    if (payload === "[DONE]") return finishMessage(), true;
    let chunk: OpenAIStreamChunk;
    try {
      chunk = JSON.parse(payload) as OpenAIStreamChunk;
    } catch {
      return false; // a malformed chunk is skipped; the rest of the stream still counts
    }
    if (chunk.error) {
      const e = chunk.error;
      fail(OVERLOADED.test(`${e.type ?? ""} ${String(e.code ?? "")}`) ? "overloaded_error" : "api_error");
      return true;
    }
    if (chunk.usage) usage = chunk.usage;
    for (const choice of chunk.choices ?? []) {
      if (typeof choice.delta?.content === "string" && choice.delta.content) onText(choice.delta.content);
      if (choice.delta?.tool_calls) onTool(choice.delta.tool_calls);
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    return false;
  };

  const pump = async (): Promise<void> => {
    let buf = "";
    try {
      for (;;) {
        const { value, done: eof } = await reader.read();
        if (done) return;
        if (eof) break;
        armPing();
        buf += dec.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.startsWith("data:") && onData(line.slice(5).trim())) return;
        }
      }
      const last = buf.trim();
      if (last.startsWith("data:") && onData(last.slice(5).trim())) return;
      // Some providers end without `[DONE]`; a seen finish_reason still makes a complete message.
      if (finish !== null) finishMessage();
      else fail("api_error");
    } catch {
      fail("api_error"); // a broken upstream body (reset, aborted) becomes an Anthropic stream error
    }
  };

  return new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      send("message_start", {
        type: "message_start",
        message: {
          id: newId("msg"),
          type: "message",
          role: "assistant",
          model: o.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      });
      armPing();
      void pump();
    },
    cancel() {
      done = true;
      clearTimeout(timer);
      return reader.cancel();
    },
  });
}
