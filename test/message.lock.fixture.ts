import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripInherited } from "../src/claude/connection.env.ts";

// A fake API on this machine that plays the model: it streams a scripted reply (a tool call, or plain text) to the real `claude`
// and records what it was sent. Nothing leaves the machine and the key is a dummy.

export type Reply = { tool: string; input: object } | { text: string; inputTokens?: number };
export type Step = Reply | ((body: Body) => Reply | Promise<Reply>);
export interface Body { model: string; stream?: boolean; tools?: { name: string }[]; messages: { role: string; content: unknown }[] }

export interface LockLab {
  root: string;
  /** What a child runs with: the fake API, the dummy key and temp dirs only. */
  env: Record<string, string>;
  /** The model: answers each request that offers tools (a chat turn's, or a helper's). */
  model: Step;
  /** Every request that offered tools, oldest first. */
  turns: Body[];
  close(): void;
}

export function lockLab(): LockLab {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cm-lock-")));
  const home = join(root, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const turns: Body[] = [];
  const api = Bun.serve({
    port: 0, hostname: "127.0.0.1", idleTimeout: 60,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/v1/messages/count_tokens") return Response.json({ input_tokens: 10 });
      if (path !== "/v1/messages") return Response.json({}, { status: 404 });
      const body = (await req.json()) as Body;
      let step: Step = { text: "done" };
      if (body.tools?.length) {
        turns.push(body);
        step = lab.model;
      }
      return respond(body, typeof step === "function" ? await step(body) : step);
    },
  });
  const inherited = Object.entries(stripInherited({ PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, USER: process.env.USER, SHELL: "/bin/bash" }));
  const lab: LockLab = {
    root, turns, model: { text: "done" },
    env: {
      ...Object.fromEntries(inherited.filter((e): e is [string, string] => e[1] !== undefined)),
      HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_MANAGER_HOME: join(home, ".claude-manager"),
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: "dummy-key-for-the-lab",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
    },
    close: () => { void api.stop(true); rmSync(root, { recursive: true, force: true }); },
  };
  return lab;
}

function respond(body: Body, reply: Reply): Response {
  const tool = "tool" in reply;
  const block = tool ? { type: "tool_use", id: `toolu_${crypto.randomUUID().replaceAll("-", "")}`, name: reply.tool, input: reply.input } : { type: "text", text: reply.text };
  const usage = { input_tokens: ("inputTokens" in reply && reply.inputTokens) || 10, output_tokens: 5 };
  const message = { id: `msg_${crypto.randomUUID().replaceAll("-", "")}`, type: "message", role: "assistant", model: body.model, stop_sequence: null };
  const stop_reason = tool ? "tool_use" : "end_turn";
  if (!body.stream) return Response.json({ ...message, content: [block], stop_reason, usage });
  const events: [string, object][] = [
    ["message_start", { message: { ...message, content: [], stop_reason: null, usage } }],
    ["content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } }],
    ["content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } : { type: "text_delta", text: reply.text } }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason, stop_sequence: null }, usage }],
    ["message_stop", {}],
  ];
  return new Response(events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

/** The tool results in the last message of `body`, as one string; "" when it holds none. */
export function lastResult(body: Body | undefined): string {
  const content = body?.messages.at(-1)?.content;
  const results = Array.isArray(content) ? content.filter((b) => (b as { type?: string }).type === "tool_result") : [];
  return results.length ? JSON.stringify(results) : "";
}
