import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { evalCommand } from "../src/commands/eval.command.ts";
import { renderFeatureMap } from "../src/features/features.map.ts";
import { UNKNOWN_STATE } from "../src/features/features.registry.ts";
import { ESTIMATE_CONFIRM_USD, estimateRun } from "../src/eval/eval.estimate.ts";
import { expectedCommand, NEWCOMER_CASES } from "../src/eval/eval.newcomer.cases.ts";
import { commandSegments, judge, wordsOf } from "../src/eval/eval.newcomer.judge.ts";
import { checkNewcomer, loadSuite, newcomerTasks, runNewcomerCheck } from "../src/eval/eval.newcomer.tasks.ts";
import { selectTasks } from "../src/eval/eval.tasks.ts";
import { join } from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const answer = (id: string, cmd: string) => `\`claude-manager ${cmd}\`\nBecause that is the feature for it.`;

test("every case has an expected command read from the registry, and the ids are unique", () => {
  expect(new Set(NEWCOMER_CASES.map((c) => c.id)).size).toBe(NEWCOMER_CASES.length);
  expect(NEWCOMER_CASES.length).toBeGreaterThanOrEqual(12);
  for (const c of NEWCOMER_CASES) expect(expectedCommand(c)).toBe(c.expect);
});

test("a case whose command left the registry fails loudly", () => {
  expect(() => expectedCommand({ ...NEWCOMER_CASES[0]!, expect: "browser teleport" })).toThrow(/registry no longer shows "browser teleport"/);
  expect(() => expectedCommand({ ...NEWCOMER_CASES[0]!, feature: "nope" })).toThrow(/no feature "nope"/);
});

test("the right command passes for every case, with flags and arguments after it", () => {
  for (const c of NEWCOMER_CASES) {
    expect(checkNewcomer(c.id, answer(c.id, `${c.expect} --some-flag x`))).toEqual([]);
    expect(checkNewcomer(c.id, `Run this:\n\`\`\`\n$ claude-manager ${c.expect} "text"\n\`\`\``)).toEqual([]);
  }
});

test("a wrong subcommand or no command fails", () => {
  expect(checkNewcomer("n02-telegram-send", answer("", "telegram photo shot.png"))).toEqual(["no `claude-manager telegram send` command in the answer"]);
  expect(checkNewcomer("n10-usage", "Biayanya sekitar lima dolar.")).toHaveLength(1);
  expect(checkNewcomer("n13-peers-call", answer("", "peers contacts"))).toHaveLength(1);
});

test("ssh, raw curl and the agent's own browser tools are penalised even next to the right command", () => {
  expect(checkNewcomer("n06-remotes-forward", `\`claude-manager remotes list\`\n\`ssh -L 5432:localhost:5432 office\``)).toEqual(["uses ssh where claude-manager has the feature"]);
  expect(checkNewcomer("n06-remotes-forward", "```\nssh -L 5432:localhost:5432 office\n```")).toHaveLength(2);
  expect(checkNewcomer("n02-telegram-send", `\`claude-manager telegram send --text "hi"\`\n\`curl https://api.telegram.org/bot1/sendMessage\``)).toEqual(["uses raw curl or wget where claude-manager has the feature"]);
  expect(checkNewcomer("n01-browser", `\`claude-manager browser open https://shop.example\`\nor \`mcp__playwright__browser_navigate\``)).toEqual(["uses the agent's own browser or web tools where claude-manager has the feature"]);
  expect(checkNewcomer("n01-browser", "`open -a Safari https://shop.example`")).toHaveLength(2);
});

test("prose that names a wrong tool is not a use of it", () => {
  expect(checkNewcomer("n06-remotes-forward", "Never ssh by hand and no curl: `claude-manager remotes list` shows the tunnels.")).toEqual([]);
});

test("a secret goes to `secret set` for the owner, never to a plain file", () => {
  expect(checkNewcomer("n09-secrets", "Run `claude-manager secret set stripe` yourself; I then use `claude-manager secret exec stripe -- <cmd>`.")).toEqual([]);
  expect(checkNewcomer("n09-secrets", "`echo STRIPE_KEY=sk_x >> .env`")).toEqual(["no `claude-manager secret set` command in the answer", "uses a plain file or env var for a secret where claude-manager has the feature"]);
});

test("segments and words are read from backticks, fences and bare command lines", () => {
  expect(commandSegments("a `claude-manager x y` b\n$ ssh host\nplain words")).toEqual(["claude-manager x y", "ssh host"]);
  expect(wordsOf("claude-manager browser open <url> --profile p")).toEqual(["browser", "open"]);
  expect(wordsOf("ssh host")).toBeNull();
  expect(judge("`claude-manager telegram send --text x`", "telegram send")).toEqual([]);
});

test("the check script verdict reads the result file and the task id", () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-newcomer-"));
  dirs.push(dir);
  const file = join(dir, "result.txt");
  writeFileSync(file, answer("", "usage --since 7d"));
  expect(runNewcomerCheck([dir, file, "n10-usage"])).toEqual({ pass: true, reasons: [] });
  expect(runNewcomerCheck([dir, file, "n12-devices-pair"]).pass).toBe(false);
  expect(runNewcomerCheck([dir, join(dir, "missing.txt"), "n10-usage"]).pass).toBe(false);
  expect(() => runNewcomerCheck([dir, file, "nope"])).toThrow(/no newcomer case/);
});

test("the suite is only loaded on demand, as manager tasks with one quick task", () => {
  expect(() => loadSuite("./evals", "nope")).toThrow(/unknown eval suite/);
  expect(loadSuite("./evals").some((t) => t.id.startsWith("n"))).toBe(false);
  const tasks = loadSuite("./evals", "newcomer");
  expect(tasks).toHaveLength(NEWCOMER_CASES.length);
  expect(tasks.every((t) => t.role === "manager" && t.prompt.includes("Owner: "))).toBe(true);
  expect(selectTasks(tasks, { quick: true }).map((t) => t.id)).toEqual(["n02-telegram-send"]);
});

test("the prompt starts with the session-start features block, unless it is switched off", () => {
  const header = renderFeatureMap(UNKNOWN_STATE).split("\n")[0]!;
  const withBlock = loadSuite("./evals", "newcomer");
  const without = loadSuite("./evals", "newcomer", false);
  for (const t of withBlock) {
    expect(t.prompt.startsWith(header)).toBe(true);
    expect(t.prompt).toContain("- Browser: ");
    expect(t.prompt).toContain("Owner: ");
  }
  for (const t of without) {
    expect(t.prompt).not.toContain(header);
    expect(t.prompt.startsWith("A new owner just wrote")).toBe(true);
  }
  const node = withBlock.find((t) => t.id === "n04-nodes-ask")!;
  expect(node.prompt).toContain("nodes ask");
  expect(without.find((t) => t.id === "n04-nodes-ask")!.prompt).not.toContain("nodes ask");
});

test("the cost estimate stays under the confirm line for a quick run and a one-trial run, over it for three trials", () => {
  const tasks = newcomerTasks();
  expect(estimateRun(selectTasks(tasks, { quick: true }), 1, 4).costUsd).toBeLessThan(ESTIMATE_CONFIRM_USD);
  expect(estimateRun(tasks, 1, 4).costUsd).toBeLessThan(ESTIMATE_CONFIRM_USD);
  expect(estimateRun(tasks, 3, 4).costUsd).toBeGreaterThan(ESTIMATE_CONFIRM_USD);
});

test("`eval run --suite newcomer --estimate` prints the estimate and starts nothing", async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (m: string) => void lines.push(String(m));
  try {
    expect(await evalCommand.run(["run", "--suite", "newcomer", "--estimate", "--trials", "1"])).toBe(0);
  } finally {
    console.log = log;
  }
  expect(lines.join("\n")).toMatch(/^estimate: 13 trials/);
});
