import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestCard } from "../src/board/request.card.types.ts";
import * as cardModule from "../src/web/components/request.card.tsx";
import * as workCardModule from "../src/web/components/work.card.tsx";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { DivisionView, PoolAgent } from "../src/server/divisions.types.ts";
import { renderInline, renderMarkdown } from "../src/web/components/claude.md.preview.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { MentionText } from "../src/web/components/workspace.mention.chips.tsx";
import { PlanCard } from "../src/web/components/workspace.plan.tsx";
import { TeamRecap } from "../src/web/components/team.recap.tsx";
import { ReplyFooter } from "../src/web/components/workspace.reply.tsx";
import { SessionBody } from "../src/web/components/workspace.dock.session.tsx";
import { applyEvent, emptyChat, type ToolCall } from "../src/web/lib/managers.model.ts";
import { sendWorkspaceMessage } from "../src/web/lib/workspace.client.ts";
import { heroOf } from "../src/web/lib/workspace.hero.ts";
import { mentionSegments } from "../src/web/lib/workspace.mention.ts";
import { botLabel, CLAUDE_SPEAKER, speakerOf } from "../src/web/lib/workspace.persona.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { planOf, planProgress } from "../src/web/lib/workspace.plan.ts";
import { activityOf, attributionOf, botNamesOf, callsOf, fmtSpan, recapOf, repliesOf, spanOf, stepWords, summaryOf, toolTally, totalsOf, workersOf } from "../src/web/lib/workspace.turn.ts";

// test-only fixtures
const noop = () => {};
const earlier = { items: [], before: null, loading: false, error: null } as never;
const div = (over: Partial<DivisionView> = {}): DivisionView => ({
  id: "default", name: "Default", purpose: "", manager: "manager", agent: "manager", implicit: true, roster: ["coder", "tester"], rules: "", scope: "", labels: {},
  template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [], ...over,
});
const pool: PoolAgent[] = [
  { name: "coder", kind: "preset", disabled: false, description: "", tier: "work", model: null },
  { name: "tester", kind: "preset", disabled: false, description: "", tier: "work", model: null },
  { name: "scraper", kind: "custom", disabled: false, description: "Pulls pages", tier: "work", model: null },
];
const worker = (over: Partial<WorkerView>): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "coder", description: "Build the form", status: "running", by: null, startedAt: "2026-12-05T10:00:00.000Z",
  lastTool: "Edit", unsafe: false, transcriptPath: null, toolUseId: "tu1", ...over,
});
const agent = (id: string, bot: string, task: string, status: ToolCall["status"] = "running"): ToolCall => ({ id, name: "Agent", input: { subagent_type: bot, description: task }, status });
const entry = (over: Partial<ChangeEntry>): ChangeEntry => ({ id: "task:t1", kind: "worker", managerId: "m1", turnId: null, at: "2026-12-05T10:01:00.000Z", state: "done", files: [], added: 0, removed: 0, ...over } as ChangeEntry);
const max = speakerOf(div());

/** A recorded team turn as the host streams it: the owner asks, the manager plans with TodoWrite and hands off to two bots. */
const teamTurn = () => [
  { type: "user", uuid: "u1", text: "@src/form.tsx add validation and test it" },
  { type: "message", msgId: "m1", text: "Here is the plan.", toolUses: [{ id: "td1", name: "TodoWrite", input: { todos: [{ content: "Build the form validation", status: "in_progress" }, { content: "Test the form end to end", status: "pending" }, { content: "Check the results", status: "pending" }] } }] },
  { type: "message", msgId: "m1", text: "", toolUses: [{ id: "tu1", name: "Agent", input: { subagent_type: "coder", description: "Build the form validation" } }, { id: "tu2", name: "Agent", input: { subagent_type: "tester", description: "Test the form end to end" } }] },
].reduce((v, ev) => reduceView(v, ev as never), emptyView());

describe("persona: one helper for names and faces", () => {
  test("the chat's speaker and bots carry the same names as the new-chat hero", () => {
    expect(max).toEqual({ role: "manager", nickname: "Max", title: "Manager", team: "Default", manager: true });
    const hero = heroOf("manager", { items: [div()], pool });
    expect(hero.manager).toEqual({ role: max.role, nickname: max.nickname, title: max.title });
    expect(hero.bots.map((b) => b.nickname)).toEqual(["Cody", "Tess"]);
    expect(botLabel("coder", pool)).toBe("Cody (coder)");
    expect(botLabel("scraper", pool)).toBe("scraper");
    expect(speakerOf(div({ id: "web", name: "Frontend", implicit: false }))).toMatchObject({ nickname: managerPersona("web").nickname, title: "Frontend manager", icon: managerPersona("web").icon });
    expect(speakerOf(undefined)).toBe(CLAUDE_SPEAKER);
  });
});

describe("attribution of turns", () => {
  test("a manager alone answered directly; a delegated turn names each bot with its role; plain Claude says nothing", () => {
    expect(attributionOf(max, [], pool)).toBe("Max answered directly");
    expect(attributionOf(max, ["coder", "tester"], pool)).toBe("Max delegated to Cody (coder) and Tess (tester)");
    expect(attributionOf(CLAUDE_SPEAKER, [], pool)).toBeNull();
  });

  test("replies are cut at owner messages and a reply's bots come from its Agent calls, each once", () => {
    const v = teamTurn();
    const replies = repliesOf(v.chat.messages);
    expect(replies).toEqual([{ user: "u1", ids: ["m1"] }]);
    const calls = callsOf(replies[0]!, v.chat);
    expect(botNamesOf([...calls, agent("tu3", "coder", "again")])).toEqual(["coder", "tester"]);
    expect(workersOf(calls, [worker({}), worker({ taskId: "x", toolUseId: "other" })]).map((w) => w.taskId)).toEqual(["t1"]);
  });

  test("the thread opens a delegated reply with Max's line and the bots' faces, and a manager-only reply says it answered directly", () => {
    const v = teamTurn();
    v.workerViews = [worker({}), worker({ taskId: "t2", type: "tester", toolUseId: "tu2", lastTool: "Bash" })];
    const html = renderToStaticMarkup(<ChatThread view={v} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running crew={{ speaker: max, pool, mood: "waiting" }} />);
    expect(html).toContain("Max delegated to Cody (coder) and Tess (tester)");
    expect(html).toContain("Manager · Default");
    expect(html).not.toContain("data-mood="); // a running step or "Working…" says it works; the face only says how a turn ended (C23)
    expect(html).toContain('aria-label="Plan"');
    const solo = [{ type: "user", uuid: "u1", text: "hi" }, { type: "message", msgId: "m1", text: "Hello.", toolUses: [] }].reduce((x, ev) => reduceView(x, ev as never), emptyView());
    const alone = renderToStaticMarkup(<ChatThread view={solo} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: max, pool }} />);
    expect(alone).toContain("Max answered directly");
    expect(alone).not.toContain("delegated to");
  });

  test("the user bubble shows its @path as a file chip", () => {
    const html = renderToStaticMarkup(<ChatThread view={teamTurn()} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: max, onOpenFile: noop }} />);
    expect(html).toContain('title="Open src/form.tsx"');
    expect(html).not.toContain("@src/form.tsx");
  });
});

describe("which answer is for which message (chat-reply.md, stage 2)", () => {
  const ASK = "cccccc33-0000-4000-8000-000000000001";
  const ANSWER = "msg_answer";
  const fates = [{ uuid: ASK, at: 1, state: "done" as const, task: 7 }];
  const show = (view: ReturnType<typeof emptyView>, from: unknown = earlier, filed: typeof fates = []) =>
    renderToStaticMarkup(<ChatThread view={view} earlier={from as never} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: max }} fates={filed} />);
  const after = (answer: string, links: unknown) => [
    { type: "user", uuid: ASK, text: `fix the form\n\n[msg ${ASK.slice(0, 6)}]` },
    { type: "message", msgId: ANSWER, text: answer, toolUses: [] },
    { type: "turn_end", userMessageUuid: ASK, ok: true, links },
  ].reduce((x, ev) => reduceView(x, ev as never), emptyView());
  const rows = (user: object, answer: object) => ({ items: [
    { id: ASK, role: "user", ts: null, text: "fix the form", tools: [], ...user },
    { id: "row-1", mid: ANSWER, role: "assistant", ts: null, text: "Done.", tools: [], ...answer },
  ], before: null, loading: false, error: null });
  const replied = { answers: [[ANSWER, ASK]], users: { [ASK]: { state: "replied", reply: ANSWER } } };
  const alone = (state: string) => ({ answers: [], users: { [ASK]: { state } } });
  const app = { answers: [], users: {}, app: [ANSWER] };
  const WORDS = ["Replied", "Read while it was working", "No reply yet", "Answering", "About your request"];
  const none = (html: string, but: string[] = []) => { for (const w of WORDS.filter((x) => !but.includes(x))) expect(html).not.toContain(w); };

  test("an answered message says Replied and its answer says what it answers, each a button to the other", () => {
    for (const html of [
      show(after("Done.", replied)),
      show(emptyView(), rows({ link: { state: "replied", reply: ANSWER } }, { answers: [ASK] })),
    ]) {
      expect(html).toContain(`data-jump="${ANSWER}"`);
      expect(html).toContain(`data-jump="${ASK}"`);
      expect(html).toContain("Answering: fix the form");
      expect(html).not.toContain("[msg ");
      none(html, ["Replied", "Answering"]);
    }
  });

  test("read in mid-turn without a mark, or a failed turn: the message says so and the answer says nothing", () => {
    for (const [state, say] of [["read", "Read while it was working"], ["unanswered", "No reply yet"]] as const) {
      for (const html of [show(after("Done.", alone(state))), show(emptyView(), rows({ link: { state } }, {}))]) {
        expect(html).toContain(say);
        expect(html).not.toContain("data-jump");
        none(html, [say]);
      }
    }
  });

  test("an app-started turn names the request its task note points at; unfiled or unmarked it says nothing", () => {
    const loaded = rows({}, { link: { state: "app" }, marks: [{ at: 0, id: 7 }] });
    for (const html of [show(after("[T-7] Done.", app), earlier, fates), show(emptyView(), loaded, fates)]) {
      expect(html).toContain("About your request: fix the form");
      expect(html).toContain(`data-jump="${ASK}"`);
    }
    none(show(after("[T-7] Done.", app)));
    none(show(after("Done.", app), earlier, fates));
    none(show(emptyView(), rows({}, { link: { state: "app" } }), fates));
  });

  test("without link data nothing is said, live or after reload", () => {
    none(show(after("[T-7] Done.", undefined), earlier, fates));
    none(show(emptyView(), rows({}, { marks: [{ at: 0, id: 7 }] }), fates));
  });

  test("a message sent while the manager works ends with its ref line, after what he points at", async () => {
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)).text); return Response.json({}); }) as unknown as typeof fetch;
    try {
      await sendWorkspaceMessage("m1", "and the footer", undefined, false, false, ASK, false, "Pointing at: x", true);
      await sendWorkspaceMessage("m1", "and the footer", undefined, false, false, ASK);
    } finally { globalThis.fetch = real; }
    expect(bodies).toEqual([`and the footer\n\n[Pointing at: x]\n\n[msg ${ASK.slice(0, 6)}]`, "and the footer"]);
  });
});

describe("activity strip state from events", () => {
  test("planning, waiting on bots, checking results, done", () => {
    expect(activityOf(true, [], []).mood).toBe("planning");
    expect(activityOf(true, [], []).label).toBe("Planning…");
    const two = activityOf(true, [worker({}), worker({ taskId: "t2", type: "tester", lastTool: null })], [], pool);
    expect(two.label).toBe("Waiting on 2 helpers");
    expect(two.bots.map((b) => [b.nickname, b.step])).toEqual([["Cody", "Editing files"], ["Tess", "Getting started"]]);
    expect(activityOf(true, [worker({ status: "completed" })], [worker({ status: "completed" })]).label).toBe("Checking results");
    expect(activityOf(false, [worker({ status: "completed" })], []).mood).toBe("done");
    // A background bot still working after the turn ended keeps the strip waiting on it.
    expect(activityOf(false, [worker({})], []).mood).toBe("waiting");
  });

  test("steps in plain words", () => {
    expect(stepWords("Read")).toBe("Reading files");
    expect(stepWords("WebSearch")).toBe("Looking things up online");
    expect(stepWords("mcp__cm__workers")).toBe("Using workers");
    expect(stepWords(null)).toBe("Getting started");
  });

  test("the strip shows each working bot with a jump to its card, and folds into a one-line summary when done", () => {
    const a = activityOf(true, [worker({})], [], pool);
    const live = renderToStaticMarkup(<ActivityStrip speaker={max} live mood={a.mood} label={a.label} bots={a.bots} />);
    expect(live).toContain("Waiting on 1 helper");
    expect(live).toContain('aria-label="Cody, Build the form, Editing files. Show its card"');
    expect(live).toContain(">Build the form</span>"); // the task, not only the tool step
    expect(live).not.toContain("aria-live"); // the page's LiveAnnouncer is the one voice
    const done = renderToStaticMarkup(<ActivityStrip speaker={max} live={false} mood="done" label="Done" bots={[]} summary="3 bots · 4m 12s · $0.38" outcome="done" />);
    expect(done).toContain("3 bots · 4m 12s · $0.38");
    expect(renderToStaticMarkup(<ActivityStrip speaker={max} live={false} mood="done" label="Done" bots={[]} />)).toBe("");
  });
});

describe("plan card", () => {
  test("TodoWrite: the last list wins, each step gets the bot whose task matches it, else the manager", () => {
    const v = teamTurn();
    const plan = planOf(callsOf(repliesOf(v.chat.messages)[0]!, v.chat), pool)!;
    expect(plan.map((p) => [p.text, p.status, p.owner])).toEqual([
      ["Build the form validation", "in_progress", "coder"], ["Test the form end to end", "pending", "tester"], ["Check the results", "pending", undefined],
    ]);
    expect(planProgress(plan)).toBe("0 of 3 done");
    const later: ToolCall = { id: "td2", name: "TodoWrite", input: { todos: [{ content: "Build the form validation", status: "completed" }] }, status: "done" };
    expect(planOf([later], pool)!.map((p) => p.status)).toEqual(["completed"]);
    expect(planOf([agent("a", "coder", "x")])).toBeNull();
  });

  test("task tools: TaskCreate numbers the steps, TaskUpdate moves status and owner, a deleted task leaves; Tess is matched by nickname", () => {
    const call = (id: string, name: string, input: object): ToolCall => ({ id, name, input, status: "done" });
    const plan = planOf([
      call("1", "TaskCreate", { subject: "Write the parser" }), call("2", "TaskCreate", { subject: "Have Tess try it" }), call("3", "TaskCreate", { subject: "Drop me" }),
      call("4", "TaskUpdate", { taskId: "1", status: "completed", owner: "coder" }), call("5", "TaskUpdate", { taskId: "3", status: "deleted" }),
      agent("6", "tester", "Try the parser"),
    ], pool)!;
    expect(plan.map((p) => [p.id, p.text, p.status, p.owner])).toEqual([["1", "Write the parser", "completed", "coder"], ["2", "Have Tess try it", "pending", "tester"]]);
  });

  test("the card shows each step with its owner's name and a progress count", () => {
    const html = renderToStaticMarkup(<PlanCard items={[{ id: "1", text: "Build it", status: "completed", owner: "coder" }, { id: "2", text: "Check it", status: "pending" }]} speaker={max} working={new Set(["coder"])} pool={pool} />);
    expect(html).toContain("1 of 2 done");
    expect(html).toContain("Cody");
    expect(html).toContain("Max");
    expect(html).toContain('aria-label="Done"');
  });
});

describe("recap and footer", () => {
  test("recap names what each finished bot did; working bots are left out", () => {
    const ws = [worker({ status: "completed" }), worker({ taskId: "t2", type: "tester", status: "completed", toolUseId: "tu2" }), worker({ taskId: "t3", type: "scraper", status: "running" }), worker({ taskId: "t4", type: "tester", status: "failed" })];
    const got = recapOf(ws, [entry({ files: [{ path: "a.ts" }, { path: "b.ts" }] as never })], pool);
    expect(got.map((r) => [r.taskId, r.nick, r.task, r.outcome, r.files])).toEqual([["t1", "Cody", "Build the form", "ok", 2], ["t2", "Tess", "Build the form", "ok", 0], ["t4", "Tess", "Build the form", "failed", 0]]);
    expect(recapOf([worker({})], [])).toEqual([]);
    const login = { id: 1, name: "Login page", hue: 1 as const, steps: [], runs: [] };
    expect(recapOf(ws, [], pool, (call) => (call === "tu2" ? login : undefined)).map((r) => r.topic?.name)).toEqual([undefined, "Login page", undefined]);
  });

  test("recap: a bot that failed then finished the same task is one retried item; ids are cut from the task", () => {
    const ws = [worker({ taskId: "a", status: "failed", description: "T-12 Add login" }), worker({ taskId: "b", status: "completed", description: "T-12 Add login", startedAt: "2026-12-05T10:05:00.000Z" }), worker({ taskId: "c", type: "tester", status: "stopped", description: "Check it" })];
    expect(recapOf(ws, [], pool).map((r) => [r.taskId, r.task, r.outcome])).toEqual([["b", "Add login", "retried"], ["c", "Check it", "stopped"]]);
    const twice = [worker({ taskId: "a", status: "failed" }), worker({ taskId: "b", status: "failed", startedAt: "2026-12-05T10:02:00.000Z" }), worker({ taskId: "c", status: "completed", startedAt: "2026-12-05T10:04:00.000Z" })];
    expect(recapOf(twice, [], pool).map((r) => [r.taskId, r.outcome])).toEqual([["c", "retried"]]);
    expect(recapOf(twice.slice(0, 2), [], pool).map((r) => [r.taskId, r.outcome])).toEqual([["b", "failed"]]);
  });

  test("the recap lists who, task and outcome, each a button that opens the worker", () => {
    const items = recapOf([worker({ status: "completed" }), worker({ taskId: "t2", type: "tester", status: "failed", description: "Run tests" })], [entry({ files: [{ path: "a.ts" }] as never })], pool);
    const html = renderToStaticMarkup(<TeamRecap items={items} onOpen={() => {}} />);
    expect(html.match(/<button/g)?.length).toBe(2);
    expect(html).toContain("Cody · Build the form · done · 1 file. Open Cody&#x27;s live view");
    expect(html).toContain('data-outcome="failed"');
    expect(html).toContain("Run tests");
    expect(html).not.toContain("hit a problem");
    expect(renderToStaticMarkup(<TeamRecap items={items} />)).not.toContain("<button");
  });

  test("summary, span and tally", () => {
    expect(summaryOf(3, 252_000, 0.38)).toBe("3 bots · 4m 12s · $0.38");
    expect(summaryOf(0, 4_000, undefined)).toBe("Answered directly · 4s");
    expect(fmtSpan(3_900_000)).toBe("1h 05m");
    // The manager's turn ended in 4 s but its bots ran for a minute: the reply took the minute.
    expect(spanOf(4_000, [worker({ endedAt: "2026-12-05T10:01:00.000Z" })])).toBe(60_000);
    expect(spanOf(4_000, [worker({})])).toBe(4_000);
    // The owner's turn and the turn a bot's hand-back started both count toward the reply.
    expect(totalsOf([{ afterId: "m1", costUsd: 0.06, durationMs: 6_000 }, { afterId: "m3", costUsd: 0.29, durationMs: 9_000 }, { afterId: "x", costUsd: 1, durationMs: 1 }], ["m1", "m2", "m3"])).toEqual({ ms: 15_000, costUsd: 0.35, isError: false });
    expect(totalsOf([], ["m1"])).toEqual({});
    expect(toolTally([agent("a", "coder", ""), { id: "b", name: "Task", input: {}, status: "done" }, { id: "c", name: "Read", input: {}, status: "done" }])).toEqual([{ name: "Agent", count: 2 }, { name: "Read", count: 1 }]);
  });

  test("the footer shows model, time, cost and tools, with Copy, Retry and Ask a bot", () => {
    const html = renderToStaticMarkup(<ReplyFooter model="claude-sonnet-4-6" ms={12_000} costUsd={0.04} tools={[{ name: "Read", count: 3 }]} copyText="x" onRetry={noop} bots={["coder"]} pool={pool} onAsk={noop} />);
    for (const s of ["Sonnet 4.6 · 12s · $0.04", "3 file reads", 'aria-label="Copy reply"', 'aria-label="Retry"', 'aria-label="Ask a bot to follow up"']) expect(html).toContain(s);
    expect(renderToStaticMarkup(<ReplyFooter tools={[]} bots={[]} onAsk={noop} />)).not.toContain("Ask a bot");
  });
});

describe("mention chips", () => {
  test("@path tokens become chips; quoted paths, folders and trailing punctuation are handled; people, emails and unsafe paths stay text", () => {
    expect(mentionSegments("@bunfig.toml why?")).toEqual([{ kind: "mention", path: "bunfig.toml", dir: false }, { kind: "text", text: " why?" }]);
    expect(mentionSegments('see @src/a.ts, then @"my notes.md" and @docs/')).toEqual([
      { kind: "text", text: "see " }, { kind: "mention", path: "src/a.ts", dir: false }, { kind: "text", text: ", then " },
      { kind: "mention", path: "my notes.md", dir: false }, { kind: "text", text: " and " }, { kind: "mention", path: "docs", dir: true },
    ]);
    for (const t of ["mail a@b.com", "ask @coder", "@../etc/passwd", "@~/x.ts", "@/etc/hosts"]) expect(mentionSegments(t)).toEqual([{ kind: "text", text: t }]);
  });

  test("a chip opens its file when it can; a folder or a title chip is a label", () => {
    expect(renderToStaticMarkup(<p><MentionText text="@a.ts and @docs/" onOpen={noop} /></p>)).toMatch(/<button[^>]*title="Open a.ts".*<span[^>]*title="docs\/"/);
    expect(renderToStaticMarkup(<p><MentionText text="@a.ts" /></p>)).not.toContain("<button");
  });
});

describe("markdown", () => {
  const md = (t: string) => renderToStaticMarkup(<div>{renderMarkdown(t)}</div>);
  test("inline code inside bold, italic and list items renders as code, without its backticks (owner bug)", () => {
    const html = md("- **`[serve.static] plugins` is set**\n- *uses `bun`*\n1. **a** and **`b`**");
    expect(html).toContain("<strong><code");
    expect(html).toContain(">[serve.static] plugins</code> is set</strong>");
    expect(html).toContain("<em>uses <code");
    expect(html).not.toContain("`");
    expect(renderToStaticMarkup(<p>{renderInline("a **b** c **d**")}</p>)).toBe("<p>a <strong>b</strong> c <strong>d</strong></p>");
  });
  test("a link inside code stays code; code inside a link's text renders", () => {
    expect(md("`[x](https://a.dev)`")).not.toContain("<a ");
    expect(md("[the `cfg`](https://a.dev)")).toContain('<a href="https://a.dev"');
    expect(md("[the `cfg`](https://a.dev)")).toContain("cfg</code></a>");
  });
  test("tables with header, rows and escaped pipes", () => {
    const html = md("| Name | Value |\n| --- | :-: |\n| `a` | 1 \\| 2 |\n| b | **3** |\n\nafter");
    expect(html).toContain("<table");
    expect(html).toMatch(/<th[^>]*>Name<\/th>/);
    expect(html).toContain("1 | 2");
    expect(html).toContain("<strong>3</strong>");
    expect(html).toContain("<p>after</p>");
  });
  test("task lists render as checkboxes, done ones struck through", () => {
    const html = md("- [x] wrote it\n- [ ] test it");
    expect(html).toContain('checked=""');
    expect(html).toContain('aria-label="Done"');
    expect(html).toContain('aria-label="Not done"');
    expect(html).toContain("line-through");
  });
  test("a code block shows its language and a Copy button; no language reads text", () => {
    const html = md("```ts\nconst a = 1;\n```\n\n```\nplain\n```");
    expect(html).toContain('aria-label="Copy ts"');
    expect(html).toContain(">ts</span>");
    expect(html).toContain("const a = 1;");
    expect(html).toContain(">text</span>");
  });
  test("quotes and rules; a paragraph stops at a list or table", () => {
    const html = md("> quoted **x**\n\n---\npara\n- item");
    expect(html).toContain("<blockquote");
    expect(html).toContain("<hr");
    expect(html).toContain("<p>para</p><ul");
  });
});

describe("the real model", () => {
  test("chat state keeps the served model and each message's own model", () => {
    const a = applyEvent(emptyChat(), { type: "message", msgId: "m1", text: "hi", toolUses: [], model: "gpt-5.5" });
    expect(a.servedModel).toBe("gpt-5.5");
    expect(a.messages[0]?.model).toBe("gpt-5.5");
    const b = applyEvent(a, { type: "message", msgId: "m2", text: "more", toolUses: [] });
    expect(b.servedModel).toBe("gpt-5.5");
    expect(b.messages[1]?.model).toBeUndefined();
  });

  test("the dock Model row explains a reroute", () => {
    const html = renderToStaticMarkup(<SessionBody session={{ model: "gpt-5.5", requested: "claude-opus-4-5", usedPct: null, costUsd: 0 }} />);
    expect(html).toContain("Requested");
    expect(html).toContain("gpt-5.5");
    expect(renderToStaticMarkup(<SessionBody session={{ model: "claude-opus-4-5", requested: "claude-opus-4-5", usedPct: null, costUsd: 0 }} />)).not.toContain("Requested");
  });

  test("a bare alias is not a reroute when a model of that family answered", () => {
    const row = (model: string, requested: string) => renderToStaticMarkup(<SessionBody session={{ model, requested, usedPct: null, costUsd: 0 }} />);
    expect(row("claude-opus-4-5-20260101", "opus")).not.toContain("Requested");
    expect(row("claude-sonnet-4-5", "sonnet[1m]")).not.toContain("Requested");
    expect(row("claude-haiku-4-5", "haiku")).not.toContain("Requested");
    expect(row("gpt-5.5", "opus")).toContain("Requested");
    expect(row("deepseek-v4", "sonnet[1m]")).toContain("Requested");
    expect(row("claude-sonnet-4-5", "opus")).toContain("Requested");
  });
});

describe("the live card of a request (live-card.md, part C)", () => {
  const card = (over: object = {}) => ({ anchor: "u1", runs: [], running: 0, row: { key: "T:7", id: 7, title: "Fix the form", label: null, state: "done", unverified: false, ...over } }) as unknown as RequestCard;
  const fates = ["u1", "u2"].map((uuid) => ({ uuid, state: "done", at: 1, task: 7 })) as never;
  const turn = (n: number) => [
    { type: "user", uuid: `u${n}`, text: `Ask ${n}` },
    { type: "message", msgId: `m${n}`, text: `Reply ${n}`, toolUses: [] },
    { type: "turn_end", userMessageUuid: `u${n}`, isError: false, costUsd: 1, durationMs: 1_000, models: null },
  ];
  const viewOf = (...turns: number[]) => turns.flatMap(turn).reduce((v, ev) => reduceView(v, ev as never), emptyView());
  const closing = (debt: string[] = []) => ({ at: Date.now(), state: "done", done: ["x"], debt, next: [], open: 0 }) as never;

  function draw(props: { cards?: RequestCard[] }, view = viewOf(1, 2), end = closing()) {
    const spies = [
      spyOn(cardModule, "RequestCardView").mockImplementation(({ card }) => <section>CARD {card.row.title}</section>),
      spyOn(cardModule, "AddedTo").mockImplementation(({ name }) => <p>ADDED {name}</p>),
      spyOn(workCardModule, "WorkCard").mockImplementation(() => <i>CLOSING</i>),
    ];
    try {
      return renderToStaticMarkup(
        <ChatThread view={view} earlier={earlier} onLoadEarlier={noop} hasTranscript pending={[]} onDismissPending={noop} running={false}
          crew={{ speaker: max, roster: [], pool: [], entries: [], onAsk: noop, onOpenWorker: noop, card: end }} sys={{ approvals: [], deviceNames: {}, readOnly: false }} onRetry={noop} onRefill={noop} fates={fates} {...props} />,
      );
    } finally { for (const s of spies) s.mockRestore(); }
  }

  test("the message that started a request holds the card, a later one says it was added", () => {
    const html = draw({ cards: [card()] });
    expect(html.match(/CARD Fix the form/g)).toHaveLength(1);
    expect(html.match(/ADDED /g)).toHaveLength(1);
    expect(html.indexOf("CARD ")).toBeLessThan(html.indexOf("ADDED "));
    expect(html).not.toContain("data-fate");
  });

  test("without cards the chat is as before: the fate lines and the closing card", () => {
    const html = draw({});
    expect(html).toBe(draw({ cards: [] }));
    expect(html.match(/data-fate/g)).toHaveLength(2);
    expect(html).toContain("CLOSING");
    expect(html).not.toContain("CARD ");
  });

  test("the closing card goes only when it would repeat the request's card", () => {
    const view = viewOf(1);
    expect(draw({ cards: [card()] }, view)).not.toContain("CLOSING");
    expect(draw({ cards: [card({ unverified: true })] }, view)).toContain("CLOSING");
    expect(draw({ cards: [card()] }, view, closing(["Which colour?"]))).toContain("CLOSING");
  });
});
