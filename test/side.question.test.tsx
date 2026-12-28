// C27: a quick question beside a working chat. It is answered by a run without tools that reads the newest messages; the chat, its files and
// its tasks never see it. No real `claude` starts: the spawn is a stand-in.
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultRun, type OneshotRun, type RunOptions } from "../src/claude/claude.oneshot.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { saveState } from "../src/host/host.state.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { ASIDE_BUDGET_USD, asideContext, makeAsideModule, QUESTION_MAX } from "../src/server/side.question.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { SideQuestion } from "../src/web/components/workspace.side.question.tsx";
import type { Aside } from "../src/web/lib/side.question.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const PATH = `/api/managers/${MID}/aside`;
const NOW = new Date(2026, 11, 14, 12, 0);
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());

const transcript = () => join(home.claude, "projects", "-w", `${MID}.jsonl`);
function chat(...texts: string[]) {
  mkdirSync(join(home.claude, "projects", "-w"), { recursive: true });
  writeFileSync(transcript(), texts.map((t, i) => `${JSON.stringify({ type: i % 2 ? "assistant" : "user", uuid: `u${i}`, message: { role: i % 2 ? "assistant" : "user", content: i % 2 ? [{ type: "text", text: t }] : t } })}\n`).join(""));
}
const envelope = (value: unknown, over: object = {}) => ({ code: 0, stderr: "", stdout: JSON.stringify({ is_error: false, total_cost_usd: 0.012, structured_output: value, ...over }) });
function aside(run?: OneshotRun) {
  const runs: { argv: string[]; opts: RunOptions }[] = [];
  const verbs: HostCall[] = [];
  const mod = makeAsideModule({
    call: async (req) => (verbs.push(req), { manager: { id: MID } }), now: () => NOW,
    run: async (argv, opts) => { runs.push({ argv, opts }); return run ? run(argv, opts) : envelope({ answer: "It is testing the page." }); },
  });
  const post = (body: unknown, o: { agent?: boolean; session?: WriteSession; signal?: AbortSignal } = {}) => {
    const req = new Request(`${BASE}${PATH}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body), signal: o.signal });
    if (o.agent) markActor(req, "manager:x");
    return mod.write(req, db, PATH, o.session ?? RW, PORT);
  };
  return { runs, verbs, post };
}

describe("asking on the side", () => {
  test("a run without tools, session or settings answers from the newest messages; the chat gets nothing and the cost comes back", async () => {
    chat("please build the page", "I am testing it now");
    const before = readFileSync(transcript(), "utf8");
    const s = aside();
    const res = await s.post({ question: "what is it doing?" });
    expect(await res.json()).toEqual({ answer: "It is testing the page.", costUsd: 0.012 });
    const { argv, opts } = s.runs[0]!;
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv).toEqual(expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config", "--setting-sources"]));
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe(String(ASIDE_BUDGET_USD));
    expect(opts.stdin).toContain("I am testing it now");
    expect(opts.stdin).toEndWith("what is it doing?");
    expect(s.verbs.map((v) => v.verb)).toEqual(["status"]); // it only reads
    expect(readFileSync(transcript(), "utf8")).toBe(before);
  });

  test("an agent, a read-only page and a bad question are refused before anything runs", async () => {
    chat("hi");
    const s = aside();
    expect((await s.post({ question: "x" }, { agent: true })).status).toBe(403);
    expect((await s.post({ question: "x" }, { session: { readOnly: true, token: null } })).status).toBe(403);
    for (const question of ["", "  ", 5, "x".repeat(QUESTION_MAX + 1)]) expect((await s.post({ question })).status).toBe(400);
    expect([s.runs, s.verbs]).toEqual([[], []]);
  });

  test("one at a time, and the next one is free once it ended", async () => {
    chat("hi");
    const gate = Promise.withResolvers<void>();
    const s = aside(async () => (await gate.promise, envelope({ answer: "yes" })));
    const first = s.post({ question: "one" });
    await Bun.sleep(20);
    expect((await s.post({ question: "two" })).status).toBe(409);
    gate.resolve();
    expect((await first).status).toBe(200);
    expect((await s.post({ question: "three" })).status).toBe(200);
  });

  test("closing the panel ends the run", async () => {
    chat("hi");
    const s = aside((_argv, opts) => defaultRun([process.execPath, "-e", "setTimeout(() => {}, 30000)"], opts));
    const stop = new AbortController();
    const at = Date.now();
    const res = s.post({ question: "long" }, { signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    expect((await res).status).toBe(502);
    expect(Date.now() - at).toBeLessThan(3000);
  });

  test("a chat the spending limit holds, or one without messages, costs nothing", async () => {
    const s = aside();
    expect((await s.post({ question: "x" })).status).toBe(409);
    chat("hi");
    await saveConfig({ ...(await loadConfig()), smart: { budget: { enabled: true, dailyUsd: 1 } } } as never);
    saveState({ version: 1, managers: [{ id: MID }] as never, pins: {} }); // test-only record
    db.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
      VALUES ('m1', ?, NULL, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, 1.2, 'v', 0)`, [MID, NOW.toISOString()]);
    const held = await s.post({ question: "x" });
    expect([held.status, (await held.json()).error]).toEqual([409, "The spending limit is reached, so a side question waits too."]);
    expect(s.runs).toEqual([]);
    db.run("DELETE FROM requests");
    expect((await s.post({ question: "x" })).status).toBe(200);
  });

  test("a failed run says so with what it cost", async () => {
    chat("hi");
    const err = console.error;
    console.error = () => undefined;
    try {
      const res = await aside(async () => envelope(undefined, { is_error: true, result: "overloaded", total_cost_usd: 0.02 })).post({ question: "x" });
      expect([res.status, (await res.json()).error]).toEqual([502, "Claude could not answer this (it cost $0.02). Try again."]);
    } finally { console.error = err; }
  });

  test("what it reads: the newest first to stay, secrets out, a long message cut", () => {
    const key = `ghp_${"a1B2".repeat(9)}`; // test-only, no real token
    const long = "x".repeat(5000);
    const lines = asideContext([{ role: "user", text: `my key ${key}`, tools: [] }, ...Array.from({ length: 30 }, () => ({ role: "assistant" as const, text: long, tools: ["Bash"] }))]).split("\n");
    expect(lines.length).toBeLessThan(12);
    expect(JSON.parse(lines[0]!)).toMatchObject({ from: "manager", used: ["Bash"] });
    expect(asideContext([{ role: "user", text: `my key ${key}`, tools: [] }])).not.toContain(key);
  });
});

describe("on the page", () => {
  const noop = () => {};
  const attach = { items: [] as object[], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false, restore: () => 0 };
  const box = (words: string, over: object = {}) => {
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const v = JSON.stringify({ text: words, images: [], at: Date.now() });
    Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k: string) => (k === "cm.draft.chat:m1" ? v : null), setItem: noop, removeItem: noop, key: () => null, length: 0 }, configurable: true });
    try {
      return renderToStaticMarkup(createElement(WorkspaceComposer, { onSend: noop, onSendNow: noop, onAside: noop, working: true, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", draftKey: "chat:m1", ...over } as never));
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had); else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  };
  test("offered while it works and there are words to ask, without files or a command", () => {
    expect(box("how far is it?")).toContain("Ask on the side");
    expect(box("")).not.toContain("Ask on the side");
    expect(box("how far?", { working: false })).not.toContain("Ask on the side");
    expect(box("how far?", { onAside: undefined })).not.toContain("Ask on the side");
    expect(box("/clear")).not.toContain("Ask on the side");
    expect(box("how far?", { attach: { ...attach, items: [{ key: "a", name: "a.png", image: true, status: "done", progress: 100, id: "f1" }] } })).not.toContain("Ask on the side");
  });
  test("the panel is marked as a side answer, shows the cost, and an answer is text, never markup", () => {
    const panel = (a: Aside) => renderToStaticMarkup(createElement(SideQuestion, { aside: a, chat: "m1", onWrite: noop, onClose: noop, onRetry: noop }));
    const html = panel({ question: "how far?", answer: "<b>half</b>", costUsd: 0.012 });
    expect(html).not.toContain("About:"); // no topic: no line about one, nothing to ask on
    expect(html).not.toContain("Ask more");
    expect(html).toContain('aria-label="Side answer"');
    expect(html).toContain("Your manager does not see this. Cost $0.01.");
    expect(html).toContain("&lt;b&gt;half");
    expect(html).toContain('aria-label="Close side answer"');
    expect(panel({ question: "q", error: "no" })).toContain("Try again");
  });
});
