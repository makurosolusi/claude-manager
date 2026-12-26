import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { BRIEF_RULE, BRIEF_WORDS_MAX, briefResult } from "../src/policy/worker.brief.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

const project = () => join(ctx.home, "project");
function agent(name: string, front: string, root = ctx.claude) {
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", `${name}.md`), `---\nname: ${name}\n${front}\n---\nPrompt.\n`);
}
const coder = () => agent("coder", "tools: Read, Edit, Write, Bash\nmodel: sonnet");

const HOST = { [HOST_SESSION_ENV]: "m-1" };
const call = (tool_input: unknown, over: Record<string, unknown> = {}, env: Record<string, string> = HOST) =>
  briefResult({ session_id: "s-1", tool_name: "Agent", tool_input, cwd: project(), ...over }, env);
const launch = (prompt: string, over: Record<string, unknown> = {}) => call({ subagent_type: "coder", prompt, ...over });

const THIN = "Fix the login bug.";
const GOOD = "Goal: fix login\nOwn: src/a.ts\nCases: 1. empty → nothing; 2. broken → nothing\nDone when: bun test passes";
const missing = (names: string, word = "sonnet") =>
  `claude-manager: this brief is too thin for a ${word} helper. It takes words literally and sees nothing of this chat. Missing: ${names}. Start each label on its own line; Cases needs at least two lines with "→" (situation → expected result). A one-line job: add "Small job: <why, 15 characters or more>".`;
const ofWords = (n: number, extra = "") => {
  const base = `${GOOD}\n${extra}`.trim();
  return `${base}\n${"word ".repeat(n - base.split(/\s+/).length)}`;
};

describe("a thin brief for a smaller model is refused", () => {
  test("1: names every missing line in order, the same way each time", () => {
    coder();
    const want = { decision: "deny" as const, rule: BRIEF_RULE, reason: missing("Goal, Own, Cases, Done when") };
    expect(launch(THIN)).toMatchObject(want);
    expect(launch(THIN)).toMatchObject(want);
    expect(call({ subagent_type: "coder", prompt: THIN }, { tool_name: "Task" })).toMatchObject(want);
  });

  test("2, 3: a complete brief passes; one arrow after Cases is not enough", () => {
    coder();
    expect(launch(GOOD)).toBeNull();
    expect(launch(GOOD)).toBeNull();
    expect(launch(GOOD.replace("; 2. broken → nothing", ""))?.reason).toBe(missing("Cases"));
  });

  test("4: labels as headings, bold, list items and capitals", () => {
    coder();
    expect(launch("## Goal\nFix login.\n**Own**: src/a.ts\n- Done when: tests pass\nCASES:\n1. empty -> nothing\n2. broken -> nothing")).toBeNull();
    expect(launch("**Goal:** fix\r\n## Own\r\n\r\nsrc/a.ts\r\n> Done when: tests pass\r\n## Cases\r\na => b, c => d")).toBeNull();
  });

  test("5, 6: an empty label and the word inside a sentence do not count", () => {
    coder();
    expect(launch(GOOD.replace("Goal: fix login", "Goal:"))?.reason).toBe(missing("Goal"));
    expect(launch(GOOD.replace("Goal: fix login", "the goal: speed"))?.reason).toBe(missing("Goal"));
  });

  test("7, 8: the launch's model wins over the file's; opus is left alone", () => {
    coder();
    expect(launch(THIN, { model: "opus" })).toBeNull();
    agent("big", "model: opus");
    expect(call({ subagent_type: "big", prompt: THIN })).toBeNull();
    expect(call({ subagent_type: "big", prompt: THIN, model: "haiku" })?.reason).toBe(missing("Goal, Own, Cases, Done when", "haiku"));
    agent("other", "model: my-model");
    expect(call({ subagent_type: "other", prompt: THIN })?.reason).toBe(missing("Goal, Own, Cases, Done when", "smaller"));
  });

  test("9, 10: only agents that edit files, and never the steward", () => {
    agent("researcher", "tools: Read, Grep");
    agent("looker", "tools:\n  - Read\n  - NotebookRead");
    agent("noedit", "disallowedTools: Edit, Write");
    agent("steward", "tools: Read, Edit");
    for (const subagent_type of ["researcher", "looker", "noedit", "steward"]) expect(call({ subagent_type, prompt: THIN })).toBeNull();
    agent("open", "description: x");
    agent("halfway", "disallowedTools: Edit");
    agent("block", "tools:\n  - Read\n  - Edit");
    for (const subagent_type of ["open", "halfway", "block"]) expect(call({ subagent_type, prompt: THIN })?.decision).toBe("deny");
  });

  test("11: no agent file, no check", () => {
    agent("x", "tools: Edit", ctx.home); // where `../x` would lead
    for (const subagent_type of ["Explore", "general-purpose", "a:b", "../x", "", undefined]) expect(call({ subagent_type, prompt: THIN })).toBeNull();
  });

  test("12: the project's agent file wins", () => {
    coder();
    agent("coder", "tools: Read", join(project(), ".claude"));
    expect(launch(THIN)).toBeNull();
  });

  test("13: only a manager's main session is checked", () => {
    coder();
    const ti = { subagent_type: "coder", prompt: THIN };
    expect(call(ti, { agent_id: "a-1" })).toBeNull();
    for (const agent_type of [undefined, "claude"]) expect(call(ti, { agent_type }, {})).toBeNull();
    expect(call(ti, { agent_type: "manager" }, {})?.decision).toBe("deny");
  });

  test("14: a small job says why", () => {
    coder();
    expect(launch("Small job: rename one label in the menu")).toBeNull();
    expect(launch("Small job: yes")?.reason).toBe(missing("Goal, Own, Cases, Done when"));
  });

  test("15: a complete but long brief needs a reason to stay one", () => {
    coder();
    expect(launch(ofWords(BRIEF_WORDS_MAX))).toBeNull();
    expect(launch(ofWords(BRIEF_WORDS_MAX + 1))?.reason).toBe(
      'claude-manager: 901 words is too much for one sonnet helper; briefs this long came back wrong most of the time. Split it into one result per brief, move background to a file and name it, or add "Why one brief: <reason, 15 characters or more>".',
    );
    expect(launch(ofWords(BRIEF_WORDS_MAX + 1, "Why one brief: both files change together or break"))).toBeNull();
  });

  test("labels: numbered, and with words before the colon", () => {
    coder();
    expect(launch("1. Goal: x\n2) Own: y\n**Done when (must pass):** z\nCases, People (dark first):\n- empty → nothing\n- broken → nothing")).toBeNull();
    expect(launch("**1.** Goal: x\nOwn · files: y\nDone when:\nz\n3. Cases:\na → b\nc → d")).toBeNull();
  });

  test("labels: a long note before the colon, as real briefs write it", () => {
    coder();
    for (const cases of [
      "Cases (each is a test; the agent files are written by the test into its temp home and a temp project):",
      "Cases (1-7 each get a test on the rendered markup, 8-10 are looked at):",
    ]) {
      expect(launch(`Goal: x\nOwn: y\n${cases}\n- empty → nothing\n- broken → nothing\nDone when: z`)).toBeNull();
    }
  });

  test("labels: a longer word, or the word mid-sentence, is not the label", () => {
    coder();
    expect(launch(GOOD.replace("Own: src/a.ts", "Owner: Malik"))?.reason).toBe(missing("Own"));
    expect(launch(GOOD.replace("Goal: fix login", "the Goal: x"))?.reason).toBe(missing("Goal"));
    expect(launch(GOOD.replace("Goal: fix login", `Goal ${"x".repeat(201)}: y`))?.reason).toBe(missing("Goal"));
  });

  test("Cases with one arrow: the message names two lines with an arrow, and both limits stay under 500", () => {
    coder();
    const one = launch(GOOD.replace("; 2. broken → nothing", ""))!.reason!;
    expect(one).toContain('at least two lines with "→"');
    expect(one.length).toBeLessThan(500);
    expect(launch(THIN)!.reason!.length).toBeLessThan(500);
    expect(launch(ofWords(BRIEF_WORDS_MAX + 1))!.reason!.length).toBeLessThan(500);
  });

  test("Small job: 12 characters are refused with the minimum stated", () => {
    coder();
    expect(launch("Small job: rename label")?.reason).toContain("<why, 15 characters or more>");
    expect(launch("Small job: rename one label in the menu")).toBeNull();
  });

  test("Indonesian text under English labels passes", () => {
    coder();
    expect(launch("Goal: perbaiki halaman masuk\nOwn: src/a.ts\nCases:\n1. kosong → tidak ada apa-apa\n2. rusak → pesan galat\nDone when: semua tes lulus")).toBeNull();
  });

  test("a releaser launch and a SendMessage call are never checked", () => {
    agent("releaser", "tools: Read, Grep, Glob, Bash\nmodel: sonnet");
    expect(call({ subagent_type: "releaser", prompt: THIN })).toBeNull();
    coder();
    expect(call({ to: "coder", message: THIN }, { tool_name: "SendMessage" })).toBeNull();
  });

  test("100 KB of empty Goal lines is decided in under 200 ms", () => {
    coder();
    const prompt = "Goal:\n".repeat(Math.ceil((100 * 1024) / 6));
    const started = performance.now();
    expect(launch(prompt)?.reason).toBe(missing("Goal, Own, Cases, Done when"));
    expect(performance.now() - started).toBeLessThan(200);
  });

  test("a sentence opening with a label word is text under an empty label", () => {
    coder();
    expect(launch(GOOD.replace("Goal: fix login", "Goal:\nReport the result: in one line"))).toBeNull();
    expect(launch(GOOD.replace("Goal: fix login", "Goal:\n2. Context: none"))?.reason).toBe(missing("Goal"));
  });

  test("16: odd input and an unreadable agent file fail open", () => {
    coder();
    for (const ti of [undefined, { subagent_type: "coder" }, { subagent_type: "coder", prompt: 7 }]) expect(call(ti)).toBeNull();
    mkdirSync(join(ctx.claude, "agents", "folder.md"), { recursive: true });
    expect(call({ subagent_type: "folder", prompt: THIN })).toBeNull();
  });
});

test("17: the real hook denies a manager's thin brief and lets a complete one through", async () => {
  const e = hookEnv();
  try {
    agent("coder", "tools: Read, Edit\nmodel: sonnet", join(e.project, ".claude"));
    const run = async (prompt: string) =>
      (await runHookProc(["bun", join(import.meta.dir, "../src/cli.ts")], e.env, JSON.stringify({ session_id: "s-1", agent_type: "manager", tool_name: "Agent", tool_input: { subagent_type: "coder", prompt }, cwd: e.project }))).stdout;
    expect(JSON.parse(await run(THIN)).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: missing("Goal, Own, Cases, Done when") });
    const passed = await run(GOOD);
    expect(passed).not.toContain('"deny"');
    expect(passed).not.toContain("this brief is too thin");
  } finally {
    e.cleanup();
  }
});
