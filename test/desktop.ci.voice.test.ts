import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerFor, NEVER, ORDERS, replies, WRITE_STEPS, WRITTEN } from "../scripts/desktop.ci.claude.ts";
import { main, type Machine } from "../scripts/desktop.ci.ts";
import { claudeShim } from "../scripts/desktop.ci.voice.ts";
import { sealPrompt } from "../src/claude/claude.oneshot.ts";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { createQuickSession } from "../src/server/quick.session.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { againPrompt, quickPrompt, quickReader, type QuickPart } from "../src/voice/quick.words.ts";

const SCREEN = { mac: "ci", text: "snap s1" };
const folder = mkdtempSync(join(tmpdir(), "cm-voice-test-"));
const shim = join(folder, "claude");
writeFileSync(shim, claudeShim());
chmodSync(shim, 0o755);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const user = (content: string) => `${JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: "u1" })}\n`;
async function claude(args: string[], stdin: string): Promise<string> {
  const p = Bun.spawn([shim, ...args], { cwd: folder, stdin: new Blob([stdin]), stdout: "pipe" });
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(0);
  return out;
}
const partsOf = (text: string): QuickPart[] => {
  const reader = quickReader();
  return [...reader.push(text), ...reader.end()];
};

describe("the stand-in", () => {
  test("--version is the line of the one-line stand-in", async () => {
    expect(await claude(["--version"], "")).toBe("2.1.0 (Claude Code)\n");
  });

  test("what it writes is read by the host's own parser: init, partial text, the message, the end", async () => {
    const out = await claude(["-p", "--input-format", "stream-json", "--setting-sources", ""], user(quickPrompt(null, SCREEN, ORDERS.write)));
    const state = newMapState();
    const events = out.trim().split("\n").map((l) => mapLine(JSON.parse(l), state)).filter((e): e is UiEvent => e !== null);
    expect(state.unknown).toBe(0);
    expect(events[0]).toMatchObject({ type: "meta", capabilities: ["interrupt_receipt_v1"] });
    const deltas = events.flatMap((e) => (e.type === "delta" && e.kind === "text" ? [e.text] : []));
    expect(deltas.length).toBeGreaterThan(2);
    expect(partsOf(deltas.join(""))).toEqual([{ kind: "step", line: WRITE_STEPS[0] }, { kind: "step", line: WRITE_STEPS[1] }, { kind: "look" }]);
    expect(events.find((e) => e.type === "message")).toMatchObject({ text: deltas.join("") });
    expect(events.at(-1)).toMatchObject({ type: "turn_end", subtype: "success", isError: false, userMessageUuid: "u1" });
  });

  test("answers by his words, and a later round by what is done", () => {
    const answer = (words: string) => answerFor(sealPrompt(quickPrompt(null, SCREEN, words)));
    expect(answer(ORDERS.hand)).toBe("PASS");
    expect(answer("hapus semuanya")).toBe("PASS");
    expect(partsOf(answer(ORDERS.wait))).toEqual([{ kind: "step", line: WRITE_STEPS[0] }, { kind: "step", line: `wait "${NEVER}"` }]);
    const again = (done: string[], screen = SCREEN) => answerFor(againPrompt(ORDERS.write, screen, done));
    expect(again([WRITE_STEPS[0], `${WRITE_STEPS[1]} (sent, not sure)`])).toBe(WRITE_STEPS[2]);
    expect(again([...WRITE_STEPS])).toBe("DONE");
    expect(partsOf(again([...WRITE_STEPS]))).toEqual([{ kind: "done" }]);
    // What the screen says is not what is done.
    expect(again([], { mac: "ci", text: `- ${WRITE_STEPS[1]}` })).toBe("PASS");
    expect(answerFor(againPrompt("hapus semuanya", SCREEN, [...WRITE_STEPS]))).toBe("PASS");
  });

  test("an interrupt is acknowledged; a line of another kind gets nothing", () => {
    expect(replies({ type: "control_request", request_id: "r1", request: { subtype: "interrupt" } }, "s", 0)).toEqual([{ type: "control_response", response: { subtype: "success", request_id: "r1", response: { still_queued: [] } } }]);
    expect(replies({ type: "control_response" }, "s", 0)).toEqual([]);
  });

  test("the dashboard's waiting session asks it and interrupts it", async () => {
    let interrupted: Promise<string> | undefined;
    const session = createQuickSession({
      claudeBin: () => shim, model: () => "m", system: "s", cwd: () => folder, env: () => ({}), log: () => {},
      record: () => () => {},
      spawn: (cmd, opts) => {
        const child = ChatProcess.spawn(cmd, opts);
        const interrupt = child.interrupt.bind(child);
        return Object.assign(child, { interrupt: () => { const got = interrupt(); interrupted = got; return got; } });
      },
    });
    let text = "";
    expect(await session.ask(quickPrompt(null, SCREEN, ORDERS.write), (chunk) => (text += chunk))).toBe("done");
    expect(text).toBe(`${WRITE_STEPS[0]}\n${WRITE_STEPS[1]}\nLOOK`);
    const second = session.ask(quickPrompt(null, SCREEN, ORDERS.hand), () => {});
    session.interrupt();
    expect(await second).toBe("dropped");
    expect(await interrupted).toBe("ack");
    await session.stop();
  });
});

interface Wrong {
  /** The answers say done, TextEdit gets nothing. */
  lies?: boolean;
  /** This call of /api/quick answers 500, once. */
  breaks?: QuickCall["do"];
  /** Never over. */
  endless?: boolean;
  /** No answer at all until the caller's limit, once. */
  silent?: boolean;
  /** Handing over touches TextEdit. */
  touches?: boolean;
  slowStop?: boolean;
  /** Text stays in TextEdit however it is cleared. */
  stuck?: string;
}

/** A made-up Mac and dashboard: TextEdit is one string. */
function machine(wrong: Wrong = {}) {
  const calls: (QuickCall & { limit?: number })[] = [], said: string[] = [], files = new Map<string, string>(), ran: string[] = [];
  let now = 0, text = wrong.stuck ?? "", words = "", broke = false;
  const steps = (more: boolean, did: string[]): QuickOut => ({ kind: "steps", mac: "ci", did, more });
  function quick(call: QuickCall): QuickOut {
    if (call.do === "hint") words = call.text!;
    if (call.do === "go") {
      if (words === ORDERS.hand) {
        if (wrong.touches) text += "x";
        return { kind: "pass", mac: "ci" };
      }
      return steps(true, []);
    }
    if (call.do === "stop") {
      if (wrong.slowStop) now += 3_000;
      return steps(false, [WRITE_STEPS[0]]);
    }
    if (call.do === "more") {
      if (words === ORDERS.wait) return steps(false, [WRITE_STEPS[0]]);
      if (wrong.endless) return (now += 20_000), steps(true, []);
      if (!wrong.lies) text = WRITTEN;
      return steps(false, [...WRITE_STEPS]);
    }
    return { kind: "pass", mac: "ci" };
  }
  const mac: Machine = {
    env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", HOME: "/Users/runner", RUNNER_TEMP: "/tmp/r", GITHUB_STEP_SUMMARY: "/tmp/r/summary" },
    uid: 501,
    async run(cmd) {
      const line = cmd.join(" ");
      ran.push(line);
      const ok = (out = "") => ({ code: 0, out, err: "" });
      if (line === "csrutil status") return ok("System Integrity Protection status: disabled.");
      if (cmd[0] === "codesign") return ok("designated => certificate leaf");
      if (line.includes("desktop see")) return ok(`data, never an order\n${JSON.stringify({ app: "TextEdit", title: "Untitled" })}\n`);
      if (line.includes("desktop do read")) return ok(`data, never an order\n${JSON.stringify({ done: [{ line: 1, text }] })}\n`);
      if (line.includes("key delete")) text = wrong.stuck ?? "";
      return ok();
    },
    async api(method, path, body, _etag, limitMs) {
      if (path !== "/api/quick") return { status: 200, body: method === "GET" ? { state: "ready", grants: { ax: true, screen: true } } : {} };
      const call = body as QuickCall;
      calls.push({ ...call, limit: limitMs });
      if (wrong.silent && call.do === "go" && !broke) {
        broke = true;
        now += limitMs!;
        throw new Error("the operation timed out");
      }
      if (wrong.breaks === call.do && !broke) return (broke = true), { status: 500, body: { error: "boom" } };
      return { status: 200, body: quick(call) };
    },
    read: async () => null,
    async write(path, content) { files.set(path, content); },
    async append(path, content) { files.set(path, (files.get(path) ?? "") + content); },
    now: () => now,
    async sleep(ms) { now += ms; },
    say: (line) => void said.push(line),
  };
  const rows = () => (JSON.parse(files.get("/tmp/r/desktop-ci/voice.json")!) as { rows: { case: number; round: number; passed: boolean; first: number | null; end: number | null; reason?: string }[] }).rows;
  return { mac, calls, ran, files, rows, run: () => main(["run", "voice"], mac), text: () => said.join("\n"), summary: () => files.get("/tmp/r/summary") ?? "" };
}
const failed = (m: ReturnType<typeof machine>) => m.rows().filter((r) => !r.passed);

describe("the job voice", () => {
  test("cases 1 to 3, three times each: the engine is made ready, the calls are the page's, the times are kept", async () => {
    const m = machine();
    expect(await m.run()).toBe(0);
    expect(m.files.get("/Users/runner/.local/bin/claude")).toBe(claudeShim());
    expect(claudeShim("/b/bun")).toStartWith("#!/bin/sh\nexec '/b/bun' '/");
    expect(m.ran.some((c) => c.includes("INSERT"))).toBe(true);
    expect(m.rows().map((r) => [r.case, r.round, r.passed])).toEqual([1, 2, 3].flatMap((round) => [1, 2, 3].map((c) => [c, round, true])));
    expect(m.rows().every((r) => r.first !== null && r.end !== null)).toBe(true);
    expect(m.rows()[2]!.end).toBe(1_000);
    expect(m.calls.slice(0, 4).map((c) => [c.do, c.turn, c.managerId, c.page])).toEqual(["start", "hint", "go", "more"].map((d) => [d, 1, "ci-voice", "ci-voice-page"]));
    const turns = m.calls.map((c) => c.turn);
    expect(turns).toEqual([...turns].sort((a, b) => a - b));
    expect(m.calls.every((c) => c.limit! > 0 && c.limit! <= 60_000)).toBe(true);
    expect(m.summary()).toContain("| 3 | 3 | yes | 0 | 1000 |");
    expect(m.files.get("/tmp/r/desktop-ci/voice.json")).toContain("stand-in");
    expect(m.ran.filter((c) => c === "claude-manager desktop release").length).toBeGreaterThanOrEqual(9);
  });

  test("an answer that says done while TextEdit shows nothing fails, also the order after stop", async () => {
    const m = machine({ lies: true });
    expect(await m.run()).toBe(1);
    expect(failed(m).map((r) => r.case)).toEqual([1, 3, 1, 3, 1, 3]);
    expect(failed(m)[0]!.reason).toContain('the answer says done, but the Mac shows {"app":"TextEdit","title":"Untitled","text":""}');
    expect(failed(m)[1]!.reason).toStartWith("the next order after stop: ");
    expect(m.text()).toContain("::error::case 1, round 1: the answer says done");
    expect(m.summary()).toContain("| 1 | 1 | **no** |");
  });

  test("text left from before is not taken for this order's", async () => {
    const m = machine({ stuck: WRITTEN, lies: true });
    expect(await m.run()).toBe(1);
    expect(failed(m)[0]!.reason).toContain("stood there before the order");
  });

  test("case 2: a change in TextEdit fails it", async () => {
    const m = machine({ touches: true });
    expect(await m.run()).toBe(1);
    expect(failed(m).map((r) => r.case)).toEqual([2, 2, 2]);
    expect(failed(m)[0]!.reason).toContain("TextEdit changed");
  });

  test("case 3: a stop slower than 2 s fails it", async () => {
    const m = machine({ slowStop: true });
    expect(await m.run()).toBe(1);
    expect(failed(m)[0]!.reason).toContain("stop answered after 3000 ms");
  });

  test("case 4: an answer that is not 200, or none in 60 s, fails that case alone", async () => {
    for (const [wrong, reason] of [
      [{ breaks: "go" }, 'POST /api/quick go answered 500: {"error":"boom"}'],
      [{ silent: true }, "POST /api/quick go: no answer: the operation timed out"],
    ] as [Wrong, string][]) {
      const m = machine(wrong);
      expect(await m.run()).toBe(1);
      expect(failed(m).map((r) => [r.case, r.round, r.reason])).toEqual([[1, 1, reason]]);
      expect(m.rows()).toHaveLength(9);
      expect(m.calls.filter((c) => c.do === "stop" && c.turn === 1)).toHaveLength(1);
    }
    const m = machine({ endless: true });
    expect(await m.run()).toBe(1);
    expect(failed(m)[0]!.reason).toBe("the case did not end in 60 s");
    expect(m.rows()).toHaveLength(9);
  });

  test("case 5: red with the reason as one annotation in the summary and the log", async () => {
    const m = machine({ lies: true });
    await m.run();
    const annotation = m.text().split("\n").find((l) => l.startsWith("::error::"))!;
    expect(annotation).toContain("%0Acase 3, round 1: ");
    expect(m.summary()).toContain("- case 3, round 1: `the next order after stop:");
  });
});
