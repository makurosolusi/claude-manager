import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { lockDecision,MESSAGE_TURN_DENY } from "../src/commands/hook.message.ts";
import { MESSAGE_TURN_LINE } from "../src/host/drive.rules.ts";
import { READ_DENY } from "../src/host/manager.message.ts";
import { buildTools } from "../src/mcp/mcp.tools.ts";
import { denyAllBut, dropMessageLock, expectOwnerWords, markNoOrder, MESSAGE_DENY, MESSAGE_TOOLS, noOrderStands, readMessageLock, writeMessageLock } from "../src/policy/message.lock.ts";
import { remindersDir, remindersFile } from "../src/reminders/reminder.store.ts";
import { useTempHome } from "./test.home.ts";

// The hook layer of a message turn's lock (#294), as the real command runs it, with protection off (no policy snapshot at all).

const home = useTempHome();
const ID = "11111111-2222-3333-4444-555555555555", THREAD = "ABCDEFGHJKMNPQRS";
const lock = { turn: "t", thread: THREAD, at: 1, msgs: [] };
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

async function hook(event: string, input: string, id = ID): Promise<string> {
  const p = Bun.spawn([process.execPath, CLI, "hook", event], { env: { ...process.env, CLAUDE_MANAGER_HOST_SESSION: id }, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(0);
  return out;
}
const call = (tool_name: string, tool_input: unknown = {}, more: object = {}) => JSON.stringify({ session_id: ID, tool_name, tool_input, ...more });
const decision = (out: string) => (out ? (JSON.parse(out).hookSpecificOutput.permissionDecision as string) : "none");

describe("while the lock stands", () => {
  for (const tool of ["Bash", "Write", "Edit", "Read", "Glob", "Agent", "WebFetch", "Skill", "TaskCreate", "ToolSearch", "AskUserQuestion", "mcp__cm__brain_note", "mcp__cm__peer_open", "mcp__other__do_it"]) {
    test(`${tool} is denied`, () => expect(decision(lockDecision(lock, call(tool, { thread: THREAD })))).toBe("deny"));
  }

  test("the three peer tools work for its own thread only, and for no worker", () => {
    for (const t of MESSAGE_TOOLS) {
      expect(decision(lockDecision(lock, call(t, { thread: THREAD })))).toBe("allow");
      expect(decision(lockDecision(lock, call(t, { thread: "ZZZZZZZZZZZZZZZZ" })))).toBe("deny");
      expect(decision(lockDecision(lock, call(t)))).toBe("deny"); // peer_read without a thread would list them all
      expect(decision(lockDecision(lock, call(t, { thread: THREAD }, { agent_id: "a1" })))).toBe("deny");
    }
  });

  test("a turn that only reads (Central's): peer_send is denied in plain words, reading and asking the owner work (#326)", async () => {
    const reads = { ...lock, readOnly: true as const };
    for (const t of MESSAGE_TOOLS) {
      const out = lockDecision(reads, call(t, { thread: THREAD }));
      expect([t, decision(out)]).toEqual([t, t === "mcp__cm__peer_send" ? "deny" : "allow"]);
      expect(decision(lockDecision(reads, call(t, { thread: "ZZZZZZZZZZZZZZZZ" })))).toBe("deny");
      if (decision(out) === "deny") expect(out).toContain("Central only reads");
    }
    writeMessageLock(ID, reads);
    expect(decision(await hook("message-lock", call("mcp__cm__peer_send", { thread: THREAD })))).toBe("deny");
    expect(decision(await hook("pre-tool-use", call("mcp__cm__peer_read", { thread: THREAD })))).toBe("allow");
    // An odd value is no way back to answering.
    for (const readOnly of [false, null, 0, "no"]) {
      writeFileSync(join(home.app, "host", "message-turn", `${ID}.json`), JSON.stringify({ ...lock, readOnly }));
      expect(readMessageLock(ID)).toBe("broken");
    }
    dropMessageLock(ID);
    const hit = (name: string) => READ_DENY.some((r) => name.startsWith(r.slice(0, -1)));
    expect(MESSAGE_TOOLS.filter(hit)).toEqual(["mcp__cm__peer_send"]);
  }, 20_000);

  test("a call that can't be read is denied, and so is everything under a lock that can't be read", () => {
    for (const raw of [null, "", "not json", "[]", "7"]) expect(decision(lockDecision(lock, raw))).toBe("deny");
    expect(decision(lockDecision("broken", call(MESSAGE_TOOLS[0], { thread: THREAD })))).toBe("deny");
  });

  test("the command: denied with no snapshot, unreadable input denied, allowed again once it is gone", async () => {
    writeMessageLock(ID, lock);
    expect(JSON.parse(await hook("pre-tool-use", call("Bash", { command: "ls" }))).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: MESSAGE_TURN_DENY });
    expect(decision(await hook("pre-tool-use", "{"))).toBe("deny");
    for (const e of ["stop", "verify-stop", "sleep", "prompt-context"]) expect(await hook(e, JSON.stringify({ session_id: ID, hook_event_name: "Stop" }))).toBe("");
    expect(decision(await hook("pre-tool-use", call("Bash", { command: "ls" }), "another-manager"))).toBe("none");
    dropMessageLock(ID);
    expect(decision(await hook("pre-tool-use", call("Bash", { command: "ls" })))).toBe("none");
  }, 20_000);

  const submit = (prompt: string, more: object = {}) => JSON.stringify({ session_id: ID, hook_event_name: "UserPromptSubmit", prompt, ...more });
  const context = (out: string) => (out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : "");
  const WOKEN = "<task-notification>\n<task-id>x</task-id>\n</task-notification>";

  test("under the lock prompt-context says only that the message is no order, to a self-started turn; the others stay silent", async () => {
    writeMessageLock(ID, lock);
    for (const prompt of [WOKEN, "<system-reminder>x</system-reminder>", `${WOKEN} ${MESSAGE_TURN_LINE}`]) {
      expect(context(await hook("prompt-context", submit(prompt)))).toBe(MESSAGE_TURN_LINE);
    }
    for (const input of [submit("the message text"), submit(WOKEN, { agent_id: "a1" })]) expect(await hook("prompt-context", input)).toBe("");
    for (const e of ["stop", "verify-stop", "sleep"]) expect(await hook(e, submit(WOKEN))).toBe("");
    dropMessageLock(ID);
  }, 20_000);

  test("after the lock the sign file gives the line once to every turn, until it is removed", async () => {
    markNoOrder(ID);
    expect(context(await hook("prompt-context", submit(WOKEN))).split(MESSAGE_TURN_LINE)).toHaveLength(2);
    expect(context(await hook("prompt-context", submit("[claude-manager] app turn")))).toContain(MESSAGE_TURN_LINE);
    expect(context(await hook("prompt-context", submit(`Drive: ${MESSAGE_TURN_LINE}`)))).toContain(MESSAGE_TURN_LINE); // quoted text silences nothing
    mkdirSync(remindersDir(), { recursive: true });
    writeFileSync(remindersFile(), "{broken");
    expect(context(await hook("prompt-context", submit(WOKEN)))).toContain(MESSAGE_TURN_LINE);
    // A due reminder is not swept while the line is due: the sweep may outlast the hook.
    const due = JSON.stringify({ items: [{ id: "r1", text: "x", scope: "global", status: "open", due: "2020-01-01T00:00:00.000Z" }] });
    writeFileSync(remindersFile(), due);
    expect(context(await hook("prompt-context", submit(WOKEN)))).toContain(MESSAGE_TURN_LINE);
    expect(readFileSync(remindersFile(), "utf8")).toBe(due);
    rmSync(remindersFile());
    // Only a turn that is his words ends the sign; a machine prompt never does, nor does a broken sign file.
    expectOwnerWords(ID, "do it");
    expectOwnerWords(ID, WOKEN);
    for (const prompt of [WOKEN, "do something else"]) expect(context(await hook("prompt-context", submit(prompt)))).toContain(MESSAGE_TURN_LINE);
    writeFileSync(join(appDir(), "host", "message-turn", `${ID}.after`), "{broken");
    expect(context(await hook("prompt-context", submit("do it")))).toContain(MESSAGE_TURN_LINE);
    expectOwnerWords(ID, "do it");
    expect(context(await hook("prompt-context", submit("Image 1:\n do it\n")))).not.toContain(MESSAGE_TURN_LINE);
    expect(noOrderStands(ID)).toBe(false);
    markNoOrder(ID);
    expect(context(await hook("prompt-context", submit(WOKEN), "another-manager"))).not.toContain(MESSAGE_TURN_LINE);
    rmSync(join(appDir(), "host", "message-turn", `${ID}.after`));
    expect(noOrderStands(ID)).toBe(false);
    expect(context(await hook("prompt-context", submit(WOKEN)))).not.toContain(MESSAGE_TURN_LINE);
  }, 20_000);

  test("message-lock: no lock prints nothing for every tool; with a lock it is the same deny/allow as the full hook", async () => {
    // No lock: the cheap path the match-all group runs for every tool call.
    for (const tool of ["Workflow", "Skill", "ToolSearch", "EnterWorktree", "Bash", "mcp__cm__peer_send"]) {
      expect(await hook("message-lock", call(tool, { thread: THREAD }))).toBe("");
    }
    // With a lock: unknown and future tools are denied, the three peer tools allowed for their thread only.
    writeMessageLock(ID, lock);
    for (const tool of ["Workflow", "Skill", "ToolSearch", "EnterWorktree", "Bash", "TodoWrite"]) {
      expect(decision(await hook("message-lock", call(tool, { thread: THREAD })))).toBe("deny");
    }
    expect(decision(await hook("message-lock", call("mcp__cm__peer_send", { thread: THREAD })))).toBe("allow");
    expect(decision(await hook("message-lock", call("mcp__cm__peer_read", { thread: THREAD }), "other"))).toBe("none");
    dropMessageLock(ID);
  }, 20_000);

  test("a damaged, half-written or unreadable lock file means deny", async () => {
    const dir = join(home.app, "host", "message-turn");
    mkdirSync(dir, { recursive: true });
    for (const text of ["", "{", "null", "{}", '{"turn":"t","thread":"x","at":1,"msgs":[1]}']) {
      writeFileSync(join(dir, `${ID}.json`), text);
      expect(readMessageLock(ID)).toBe("broken");
    }
    expect(decision(await hook("pre-tool-use", call(MESSAGE_TOOLS[0], { thread: THREAD })))).toBe("deny");
    dropMessageLock(ID);
    mkdirSync(join(dir, `${ID}.json`)); // not even a file
    expect(readMessageLock(ID)).toBe("broken");
  }, 20_000);
});

test("Central's tools, all of them: each layer alone shuts everything but the three (#323)", () => {
  const names = buildTools({ managerId: ID, call: async () => null, loadConfig: () => ({}) as never }, true, "central").map((t) => `mcp__cm__${t.name}`);
  for (const t of ["central_delegate", "central_overview", "brain_add", "show_owner"]) expect(names).toContain(`mcp__cm__${t}`);
  const all = [...new Set([...names, ...MESSAGE_TOOLS]),"mcp__cm__central_report", "Agent", "Task", "Bash", "Read", "Write", "Edit", "Skill", "ToolSearch", "WebFetch", "ListMcpResourcesTool", "ReadMcpResourceTool", "mcp__linear__create_issue"];
  const three = (t: string) => (MESSAGE_TOOLS as readonly string[]).includes(t);
  const byHook = all.filter((t) => decision(lockDecision(lock, call(t, { thread: THREAD }))) !== "deny");
  const byRules = all.filter((t) => !MESSAGE_DENY.some((r) => t.startsWith(r.slice(0, -1))));
  expect(byHook.sort()).toEqual(all.filter(three).sort());
  expect(byRules.sort()).toEqual(all.filter(three).sort());
  expect(byHook).toHaveLength(3);
});

test("no lock, no host session or a foreign id: no message turn", () => {
  for (const id of [undefined, null, "", ID, "../../etc/passwd"]) expect(readMessageLock(id)).toBeNull();
});

test("the deny rules cover every other name and none of the three", () => {
  const hit = (name: string) => MESSAGE_DENY.some((r) => name.startsWith(r.slice(0, -1)));
  for (const t of MESSAGE_TOOLS) expect(hit(t)).toBe(false);
  for (const t of ["Bash", "Read", "SomethingNew", "mcp__cm__brain_note", "mcp__cm__peer_open", "mcp__cm__peer_send_all", "mcp__cmx__a", "mcp__other__peer_send", "_x"]) expect([t, hit(t)]).toEqual([t, true]);
  expect(denyAllBut([])).toHaveLength(0);
});
