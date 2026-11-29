import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { handlePrompt } from "../src/commands/hook.prompt.ts";
import { lifecycleHooks } from "../src/install/lifecycle.hooks.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { HOOK_MATCHER } from "../src/policy/policy.hook.ts";
import { promptHash, TRANSCRIPT_TAIL_BYTES, verifyPrompt } from "../src/policy/policy.orders.verify.ts";
import { activeOrder, askLiftUntil, orderPath, writeOrder, type Order } from "../src/policy/policy.orders.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Grant-time checks (D1 transcript, M1/M2 scope), scheduled prompts (B1), revocation (M3). Synthetic transcripts only.
const home = useTempHome();
const { ctx } = useProject();
const S = "11111111-2222-4333-8444-555555555555", OTHER = "99999999-2222-4333-8444-555555555555"; // test-only session ids
const NOW = new Date("2026-11-29T10:00:00Z");
// test-only: the project is a repo whose origin/upstream URLs an order pins (policy.orders.remotes.test.ts covers pinning).
beforeEach(() => {
  mkdirSync(join(ctx.project, ".git"), { recursive: true });
  writeFileSync(join(ctx.project, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(ctx.project, ".git", "config"), '[remote "origin"]\n\turl = https://example.test/o.git\n[remote "upstream"]\n\turl = https://example.test/u.git\n');
});
const LATER = new Date("2026-11-29T11:00:01Z");
const transcript = () => join(home.claude, "projects", "-test-project", `${S}.jsonl`);
const PID = "aaaaaaaa-1111-4222-8333-444444444444", OLD_PID = "bbbbbbbb-1111-4222-8333-444444444444"; // test-only prompt ids
/** A typed prompt as Claude Code records it (RND/02, test/ingest.test.ts): origin human, promptSource typed, promptId. */
const userRec = (content: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "user", uuid: crypto.randomUUID(), sessionId: S, promptId: PID, origin: { kind: "human" }, promptSource: "typed",
    message: { role: "user", content }, ...extra,
  });
const writeTranscript = (...lines: string[]) => {
  mkdirSync(dirname(transcript()), { recursive: true });
  writeFileSync(transcript(), lines.map((l) => `${l}\n`).join(""));
};
const promptOrder = (prompt: string, more: { transcriptPath?: string; remote?: string; promptId?: string } = {}) =>
  writeOrder(S, ["push"], { source: "prompt", promptHash: promptHash(prompt), promptId: PID, transcriptPath: transcript(), cwd: ctx.project, now: NOW.getTime(), ...more });
const orderFile = () => JSON.parse(readFileSync(orderPath(S)!, "utf8")) as Order;
const run = (command: string, more: HookInput = {}, now = NOW, s = snapshotFor("balanced")) =>
  decide({ agent_id: "a1", agent_type: "coder", tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: S, ...more }, s, nodePolicyFs, { HOME: ctx.home }, now);

describe("D1: a prompt order is honoured only for a typed turn in the transcript", () => {
  test("a typed turn passes once and the verdict is cached", () => {
    writeTranscript(userRec("earlier"), userRec("push ke origin"));
    promptOrder("push ke origin");
    expect(run("git push origin main")).toMatchObject({ decision: "allow", rule: "owner-order:push" });
    expect(orderFile().verified).toBe(true);
    writeTranscript(); // the transcript is not read again
    expect(run("git push origin main").rule).toBe("owner-order:push");
  });

  test("content-block arrays hash like the text the hook received", () => {
    writeTranscript(userRec([{ type: "text", text: "push" }]));
    promptOrder("push");
    expect(run("git push").rule).toBe("owner-order:push");
  });

  test.each([
    ["origin human alone", { promptSource: undefined }], ["promptSource typed alone", { origin: undefined }],
  ])("a typed turn marked by %p passes", (_, extra) => {
    writeTranscript(userRec("push", extra));
    promptOrder("push");
    expect(run("git push").rule).toBe("owner-order:push");
  });

  test.each([
    ["a task notification", { origin: { kind: "task-notification", producer: "session-task" }, promptSource: undefined }],
    ["a task notification marked typed", { origin: { kind: "task-notification" } }],
    ["a record with no origin and no promptSource (fail closed)", { origin: undefined, promptSource: undefined }],
    ["an accepted suggestion (model text)", { promptSource: "suggestion_accepted" }],
    ["a turnOrigin record", { turnOrigin: "scheduled_task" }], ["a cross-session record", { promptSource: "cross-session" }],
    ["a meta record", { isMeta: true }], ["a tool result", { toolUseResult: { stdout: "" } }], ["a sidechain record", { isSidechain: true }],
  ])("%p is rejected and the verdict cached", (_, extra) => {
    writeTranscript(userRec("push"), userRec("push", extra)); // the newest matching record decides
    promptOrder("push");
    expect(run("git push")).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    expect(orderFile().verified).toBe("rejected");
    writeTranscript(userRec("push"));
    expect(run("git push").rule).toBe("owner-only:push");
  });

  test("M-b: an old typed record with the same text but another promptId never verifies; the matching one does", () => {
    writeTranscript(userRec("push", { promptId: OLD_PID }), userRec("ok"));
    promptOrder("push");
    expect(run("git push").rule).toBe("owner-only:push");
    expect(orderFile().verified).toBe(false); // undecided: the replayed record is skipped, not trusted
    appendFileSync(transcript(), `${userRec("push")}\n`);
    expect(run("git push").rule).toBe("owner-order:push");
  });

  test("M-b: an order without the hook's prompt_id is unverifiable and asks", () => {
    writeTranscript(userRec("push"));
    writeOrder(S, ["push"], { source: "prompt", promptHash: promptHash("push"), transcriptPath: transcript(), cwd: ctx.project, now: NOW.getTime() });
    expect(run("git push")).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    expect(orderFile().verified).toBe("rejected");
  });

  test("no matching record yet: ask without caching, honoured once the record lands", () => {
    writeTranscript(userRec("something else"));
    promptOrder("push");
    expect(run("git push").rule).toBe("owner-only:push");
    expect(orderFile().verified).toBe(false);
    appendFileSync(transcript(), `${userRec("push")}\n`);
    expect(run("git push").rule).toBe("owner-order:push");
  });

  test("a missing path or one outside Claude Code's projects dir is rejected", () => {
    const outside = join(ctx.outside, `${S}.jsonl`);
    writeFileSync(outside, `${userRec("push")}\n`);
    promptOrder("push", { transcriptPath: outside });
    expect(run("git push").rule).toBe("owner-only:push");
    expect(orderFile().verified).toBe("rejected");
    writeOrder(S, ["push"], { source: "prompt", promptHash: promptHash("push"), now: NOW.getTime() });
    expect(run("git push").rule).toBe("owner-only:push");
    expect(verifyPrompt(undefined, "h", PID)).toBe(false);
    expect(verifyPrompt("relative.jsonl", "h", PID)).toBe(false);
  });

  test("only the tail is read: a record older than the window counts as not found", () => {
    writeTranscript(userRec("push"), userRec("x".repeat(TRANSCRIPT_TAIL_BYTES)));
    expect(verifyPrompt(transcript(), promptHash("push"), PID)).toBeNull();
    writeTranscript(userRec("x".repeat(1000)), userRec("push"));
    expect(verifyPrompt(transcript(), promptHash("push"), PID)).toBe(true);
    expect(verifyPrompt(transcript(), promptHash("push"), undefined)).toBe(false);
  });

  test("host orders skip the transcript check", () => {
    writeOrder(S, ["push"], { source: "host", cwd: ctx.project, now: NOW.getTime() });
    expect(run("git push origin main").rule).toBe("owner-order:push");
  });
});

describe("PreToolUse under an owner order", () => {
  const host = (actions: Order["actions"], remote?: string) => writeOrder(S, actions, { source: "host", cwd: ctx.project, now: NOW.getTime(), remote });

  test("a worker's git push origin main is allowed; so is main's", () => {
    host(["push"]);
    expect(run("git push origin main")).toMatchObject({ decision: "allow", cap: "push", rule: "owner-order:push" });
    expect(run("git push origin main").reason).toContain("the owner ordered push");
    expect(run("git push origin main", { agent_id: undefined, agent_type: undefined })).toMatchObject({ decision: "allow", row: "main", rule: "owner-order:push" });
  });
  test("every family the command needs must be ordered; tag pushes need tags", () => {
    host(["push"]);
    expect(run("gh release create v1").rule).not.toStartWith("owner-order");
    expect(run("git push --tags").rule).not.toStartWith("owner-order");
    expect(run("git push origin v1.2.3").rule).not.toStartWith("owner-order");
    host(["push", "tags", "release"]);
    expect(run("git push --tags").rule).toBe("owner-order:push+tags");
    expect(run("gh release create v1").rule).toBe("owner-order:release");
  });
  test("M1/M2: force, deletes, URL remotes and off-whitelist commands still ask", () => {
    host(["push", "release", "publish", "deploy", "merge"]);
    for (const c of ["git push -f origin main", "git push origin :main", "git push https://evil.example/r main", "gh release delete v1", "vercel env rm X", "gh repo sync"]) {
      expect(run(c)).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    }
  });
  test("a pushed ref that is a tag in refs/tags or packed-refs needs tags, whatever its name", () => {
    host(["push"]);
    expect(run("git push origin release-x").rule).toBe("owner-order:push");
    mkdirSync(join(ctx.project, ".git", "refs", "tags"), { recursive: true });
    writeFileSync(join(ctx.project, ".git", "refs", "tags", "release-x"), "0".repeat(40) + "\n");
    writeFileSync(join(ctx.project, ".git", "packed-refs"), `# pack-refs with: peeled\n${"1".repeat(40)} refs/tags/Snap\n`);
    for (const c of ["git push origin release-x", "git push origin Snap"]) expect(run(c).rule).toBe("owner-only:push");
    expect(run("git push origin main").rule).toBe("owner-order:push");
    host(["push", "tags"]);
    expect(run("git push origin release-x").rule).toBe("owner-order:push+tags");
  });
  test("M-a: push flags outside the allowlist ask; -o values are not the remote", () => {
    host(["push"]);
    for (const c of ["git push --del origin main", "git push --mirro origin", "git push --pru origin", "git push --rep=evil main", "git push --no-verify origin main"]) {
      expect(run(c).rule).toBe("owner-only:push");
    }
    expect(run("git push --push-option origin evil main").rule).toBe("owner-only:push"); // targets `evil`
    expect(run("git push -u origin feat").rule).toBe("owner-order:push");
  });
  test.each(["Monitor", "PowerShell"])("M-d: %p runs its command through the same floors and cells as Bash", (tool_name) => {
    const shell = (command: string) => run(command, { tool_name, tool_input: { command, description: "d" } });
    expect(new RegExp(HOOK_MATCHER).test(tool_name)).toBe(true);
    expect(shell("git push origin main")).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    expect(shell("cat .env")).toMatchObject({ decision: "deny", rule: "secret" });
    expect(shell("claude-manager policy disable").decision).not.toBe("allow");
    expect(shell("tail -f log | grep x")).toMatchObject({ cap: "shell", rule: "compound-shell" });
    expect(shell("git add a.ts")).toMatchObject({ cap: "git" });
    host(["push"]);
    expect(shell("git push origin main").rule).toBe("owner-order:push");
  });
  test("a remote the owner named must be the one pushed to", () => {
    host(["push"], "origin");
    expect(run("git push origin main").rule).toBe("owner-order:push");
    expect(run("git push upstream main").rule).toBe("owner-only:push");
  });
  test("compound or uncertain text still asks", () => {
    host(["push"]);
    for (const c of ["git push origin main && echo ok", "git push origin $BRANCH"]) expect(run(c).decision).toBe("ask");
  });
  test("recursive rm, host control, secrets and the owner's push deny are never lifted", () => {
    host(["push", "release", "publish", "deploy", "merge"]);
    expect(run("rm -rf build").rule).toBe("owner-only:push");
    expect(run("claude-manager orders clear").rule).not.toStartWith("owner-order");
    expect(run("claude-manager policy disable").decision).not.toBe("allow");
    expect(run("git push origin main .env")).toMatchObject({ decision: "deny", rule: "secret" });
    expect(run("git push origin main", {}, NOW, snapshotFor("balanced", { coder: { push: "deny" } })).decision).toBe("deny");
  });
  test("an expired order and another session's order are ignored", () => {
    host(["push"]);
    expect(run("git push origin main", {}, LATER).rule).toBe("owner-only:push");
    expect(run("git push origin main", { session_id: OTHER }).rule).toBe("owner-only:push");
    expect(run("git push origin main", { session_id: undefined }).rule).toBe("owner-only:push");
  });
  test("m4: workers may not list orders; main may", () => {
    for (const c of ["claude-manager orders list", "claude-manager orders --json"]) expect(run(c).rule).toEndWith("owner-only:push");
    expect(run("claude-manager orders list", { agent_id: undefined, agent_type: undefined }).rule).not.toContain("owner-only");
  });
});

describe("B1: scheduled prompts", () => {
  const sched = (tool_name: string, tool_input: Record<string, unknown>, main = false) =>
    decide({ ...(main ? {} : { agent_id: "a1", agent_type: "coder" }), tool_name, tool_input, cwd: ctx.project, session_id: S }, snapshotFor("balanced"), nodePolicyFs, { HOME: ctx.home }, NOW);

  test("the hook sees the scheduling tools", () => {
    const re = new RegExp(HOOK_MATCHER);
    for (const t of ["CronCreate", "ScheduleWakeup", "RemoteTrigger"]) expect(re.test(t)).toBe(true);
    expect(re.test("CronCreateX")).toBe(false);
  });
  test.each(["CronCreate", "ScheduleWakeup", "RemoteTrigger"])("workers never schedule with %p", (tool) => {
    expect(sched(tool, { cron: "*/5 * * * *", prompt: "check CI" })).toMatchObject({ decision: "deny", cap: "agents", rule: "schedule:worker" });
  });
  test("main asks for a scheduled prompt that reads as an order, else the agents cell applies", () => {
    expect(sched("CronCreate", { cron: "0 9 * * *", prompt: "push ke origin" }, true)).toMatchObject({ decision: "ask", rule: "schedule:order" });
    expect(sched("CronCreate", { cron: "0 9 * * *", prompt: "push ke origin" }, true).reason).toContain("a scheduled prompt can't carry an owner order");
    expect(sched("ScheduleWakeup", { delaySeconds: 60, reason: "r", prompt: "/loop 5m deploy now" }, true).rule).toBe("schedule:order");
    expect(sched("CronCreate", { cron: "0 9 * * *", prompt: "check whether CI passed" }, true)).toMatchObject({ cap: "agents", rule: "role:main.agents" });
    expect(sched("RemoteTrigger", { action: "list" }, true).rule).toBe("role:main.agents");
  });
});

describe("prompt hook", () => {
  const sync = () => undefined;
  const hook = (prompt: string, more: Record<string, unknown> = {}, deps: Parameters<typeof handlePrompt>[1] = {}) =>
    handlePrompt({ session_id: S, prompt, transcript_path: transcript(), prompt_id: PID, ...more }, { now: NOW, sync, verifyWaitMs: 0, ...deps });
  const snapshot = () => {
    mkdirSync(home.app, { recursive: true });
    writeFileSync(policySnapshotPath(), "{}");
  };
  test("an order is stored unverified with the transcript path, hash, prompt id and named remote", async () => {
    writeTranscript(userRec("something else")); // its record has not landed yet: undecided
    expect(await hook("push ke origin")).toEqual(["push"]);
    expect(orderFile()).toMatchObject({
      source: "prompt", transcript_path: transcript(), prompt_hash: promptHash("push ke origin"), prompt_id: PID, remote: "origin", verified: false,
    });
  });
  test("M-c: the hook verifies, retrying while the transcript lags, and syncs only after it passed", async () => {
    snapshot();
    let syncs = 0;
    writeTranscript(userRec("earlier"));
    setTimeout(() => appendFileSync(transcript(), `${userRec("push ke origin")}\n`), 120);
    await hook("push ke origin", {}, { sync: () => syncs++, verifyWaitMs: 2000 });
    expect([orderFile().verified, syncs]).toEqual([true, 1]);
    writeTranscript(userRec("push", { origin: { kind: "task-notification" } }));
    await hook("push", {}, { sync: () => syncs++, verifyWaitMs: 2000 });
    expect([orderFile().verified, syncs]).toEqual(["rejected", 1]);
  });
  test("M-c: only a trusted order lifts the push-family ask rules", () => {
    writeTranscript(userRec("push"));
    promptOrder("push", { promptId: OLD_PID });
    expect(askLiftUntil(NOW)).toBeNull(); // unverified
    promptOrder("push");
    expect(askLiftUntil(NOW)).toBeNull(); // still unverified until a check ran
    expect(run("git push").rule).toBe("owner-order:push");
    expect(askLiftUntil(NOW)).toBe(orderFile().until);
    writeOrder(S, ["push"], { source: "host", now: NOW.getTime() });
    expect(askLiftUntil(NOW)).toBe(orderFile().until);
  });
  test("M3: a negated clause revokes from the active order and is audited; an empty order is deleted", async () => {
    writeOrder(S, ["push", "release"], { source: "host" });
    expect(await handlePrompt({ session_id: S, prompt: "jangan push dulu" }, { sync })).toEqual([]);
    expect(activeOrder(nodePolicyFs, S, new Date())?.actions).toEqual(["release"]);
    const audit = readFileSync(join(home.app, "policy-audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(audit.at(-1)).toMatchObject({ kind: "revoke", rule: "revoke:push", decision: "deny", actions: ["push"] });
    await handlePrompt({ session_id: S, prompt: "batal release" }, { sync });
    expect(nodePolicyFs.readText(orderPath(S)!)).toBeNull();
  });
  test("m5: the prompt hook runs in the background", () => {
    const h = lifecycleHooks(process.execPath, undefined, true).find((x) => x.event === "UserPromptSubmit")!;
    expect(h.group.hooks[0]).toMatchObject({ async: true });
  });
});
