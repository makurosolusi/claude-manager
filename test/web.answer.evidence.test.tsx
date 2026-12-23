// P11: an answer that says the work is done shows what backs it, from its own runs and the checks of its helpers' reports; else nothing.
import { describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { checkedReports, checkedModule } from "../src/server/checked.api.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ClaimCheck, ReportRecord } from "../src/verify/verify.types.ts";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread, type Crew } from "../src/web/components/workspace.chat.tsx";
import { evidenceOf, saysDone } from "../src/web/lib/answer.evidence.ts";
import type { ChatMessage, ToolCall } from "../src/web/lib/managers.model.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

useTempHome();
// test-only fixtures
const noop = () => {};
const call = (id: string, name: string, input: unknown, over: Partial<ToolCall> = {}): ToolCall => ({ id, name, input, status: "done", ...over });
const bash = (id: string, command: string, preview = "", over: Partial<ToolCall> = {}) => call(id, "Bash", { command }, { preview, ...over });
const edit = (id: string) => call(id, "Edit", { file_path: "/p/a.ts" });
const PASS = " 12 pass\n 0 fail\nRan 12 tests";
const words = (...a: Parameters<typeof evidenceOf>) => evidenceOf(...a).map((p) => p.text);
const at = (min: number) => Date.UTC(2026, 11, 23, 10, min);
const helper = (agentId: string, end?: number): WorkerView => ({ taskId: agentId, agentId, type: "coder", description: "Build it", status: end === undefined ? "running" : "completed", by: null, startedAt: new Date(at(0)).toISOString(), ...(end === undefined ? {} : { endedAt: new Date(at(end)).toISOString() }), lastTool: null, unsafe: false, toolUseId: `call-${agentId}` }) as unknown as WorkerView;
const check = (verdict: ClaimCheck["verdict"], pass?: number): ClaimCheck => ({ claim: { kind: "tests", text: "tests pass" }, verdict, ...(pass ? { evidence: { toolUseId: "t", cmd: "bun test", exit: 0, seq: 1, tests: { runner: "bun", pass, fail: 0 } } } : {}) });
const record = (agentId: string, over: Partial<ReportRecord> = {}): ReportRecord => ({
  v: 1, rid: `r-${agentId}`, key: "m1", agentId, role: "coder", model: "", cwd: "/p", at: new Date(at(1)).toISOString(), status: "DONE", briefHash: "", files: [], commits: [], risk: { level: "low", reasons: [] }, checks: [],
  shape: { chars: 0, reshaped: false }, need: "none", spot: false, blocks: 0, mgrOffset: 0, label: "", ...over,
});

describe("what backs it", () => {
  test("it must say it is done, in either language; \"not done yet\" does not", () => {
    for (const t of ["The page is finished.", "Sudah selesai, Pak.", "Fixed: the menu opens.", "Bug itu sudah diperbaiki."]) expect([t, saysDone(t)]).toEqual([t, true]);
    for (const t of ["I am looking at it.", "Not done yet.", "Belum selesai.", "Here is the plan."]) expect([t, saysDone(t)]).toEqual([t, false]);
    expect(words("Here is the plan.", [bash("t", "bun test", PASS)])).toEqual([]);
  });
  test("its own runs after the last change, with their count; no run: nothing, never \"verified\"", () => {
    expect(words("Done.", [edit("e"), bash("t", "bun test a", PASS), bash("c", "bunx tsc --noEmit")])).toEqual(["12 tests passed", "type check passed"]);
    expect(words("Done. All tests pass.", [edit("e")])).toEqual([]);
    expect(words("Done.", [bash("t", "bun test a", PASS), edit("e")])).toEqual([]);
  });
  test("a failed check, one with an unknown end or one another command hides is none", () => {
    expect(words("Done.", [bash("c", "bunx tsc --noEmit"), bash("t", "bun test", "Exit code 1\n 3 pass\n 1 fail\n", { status: "error" })])).toEqual([]);
    expect(words("Done.", [call("t", "Bash", { command: "bun test", run_in_background: true }, { preview: "Command running in background" })])).toEqual([]);
    expect(words("Done.", [bash("t", "bun test", "", { status: "running" })])).toEqual([]);
    expect(words("Done.", [bash("c", "bunx tsc --noEmit || true")])).toEqual([]);
  });
  test("a picture made after the last change, and the pull request it opened; a file it only read is no picture", () => {
    const images = [{ key: "k", mime: "image/png" }];
    expect(words("Done.", [call("s0", "shot", {}, { images }), edit("e"), call("s", "shot", {}, { images }), call("r", "Read", {}, { images })])).toEqual(["1 picture"]);
    expect(evidenceOf("Done.", [bash("p", "gh pr create --fill", "https://github.com/me/app/pull/12")])).toEqual([{ text: "pull request 12", href: "https://github.com/me/app/pull/12" }]);
    expect(evidenceOf("Done.", [bash("p", "gh pr create --fill", "javascript:alert(1)/pull/12")])).toEqual([]);
  });
  test("helpers: a run from before one stopped is old; only checked reports count, against all of them", () => {
    const before = bash("t", "bun test", PASS, { startedAt: at(5) });
    const after = bash("t2", "bun test", PASS, { startedAt: at(15) });
    expect(words("Done.", [before], [helper("a1", 10)])).toEqual([]);
    expect(words("Done.", [after], [helper("a1", 10)])).toEqual(["12 tests passed"]);
    expect(words("Done.", [after], [helper("a1", 10), helper("a2")])).toEqual([]);
    expect(words("Done.", [], [helper("a1", 10), helper("a2", 11)], [{ agentId: "a1", tests: 40 }, { agentId: "other", tests: 9 }])).toEqual(["1 of 2 helper reports checked (40 tests passed)"]);
  });
});

describe("which reports count as checked", () => {
  const ids = (...r: ReportRecord[]) => checkedReports(r).map((x) => x.agentId);
  test("claims its own run backs, or a look by the manager", () => {
    expect(checkedReports([record("a1", { checks: [check("verified", 40)] })])).toEqual([{ agentId: "a1", tests: 40 }]);
    for (const how of ["diff", "check", "review"] as const) expect(ids(record("a1", { need: "verify", resolved: { how, at: "", ref: "" } }))).toEqual(["a1"]);
  });
  test("a helper's word, a report still to check, a label and anything contradicted are not", () => {
    expect(ids(record("a1"), record("a2", { checks: [check("untraced")] }), record("a3", { need: "verify", checks: [check("verified", 4)] }))).toEqual([]);
    for (const how of ["labelled-unverified", "owner-notified", "manager-ok"] as const) expect(ids(record("a1", { need: "verify", resolved: { how, at: "", ref: "" } }))).toEqual([]);
    expect(ids(record("a1", { checks: [check("contradicted")], need: "verify", resolved: { how: "diff", at: "", ref: "" } }))).toEqual([]);
  });
  test("the read needs the page's token and says only ids and numbers", async () => {
    const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
    writeRecord(record("a1abcdef", { key: MID, rid: "r-a1abcdef", brief: "secret plan", checks: [check("verified", 3)] }));
    const url = `http://127.0.0.1:5759/api/managers/${MID}/checked`;
    const get = (h: object) => checkedModule.read(undefined as never, new URL(url), new Request(url, { headers: h as never }), { readOnly: false, token: "t" })!;
    expect((await get({})).status).toBe(403);
    expect(await (await get({ "x-cm-token": "t" })).json()).toEqual({ reports: [{ agentId: "a1abcdef", tests: 3 }] });
  });
});

describe("under the answer", () => {
  const msg = (id: string, role: ChatMessage["role"], text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, text, toolIds: [], ...over });
  const show = (said: string, tools: ToolCall[], crew: Partial<Crew> = {}, over: Partial<ChatView> = {}) => {
    const v = emptyView();
    const view = { ...v, chat: { ...v.chat, messages: [msg("u1", "user", "do it"), msg("a1", "assistant", said, { toolIds: tools.map((t) => t.id) })], tools: Object.fromEntries(tools.map((t) => [t.id, t])) }, ...over };
    return renderToStaticMarkup(<ChatThread view={view} earlier={{ items: [], before: null, loading: false, error: null }} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: CLAUDE_SPEAKER, ...crew }} />);
  };
  test("one line when something backs it, none without, none for a stopped answer", () => {
    expect(show("Done.", [bash("t", "bun test", PASS)])).toMatch(/aria-label="Evidence".*Backed by: 12 tests passed/);
    expect(show("Done. Tests pass.", [])).not.toContain("Evidence");
    expect(show("Done.", [bash("t", "bun test", PASS)], { mood: "stopped" })).not.toContain("Evidence");
  });
  test("the check of a helper's report", () => {
    const agent = call("call-a1", "Agent", { subagent_type: "coder", description: "Build it" });
    expect(show("Done.", [agent], { checked: [{ agentId: "a1" }] }, { workerViews: [helper("a1", 5)] })).toContain("Backed by: 1 helper report checked");
    expect(show("Done.", [agent], {}, { workerViews: [helper("a1", 5)] })).not.toContain("Evidence");
  });
  test("a check read after the answer was drawn still reaches it", async () => {
    const restore = installTinyDom();
    const agent = call("call-a1", "Agent", { subagent_type: "coder", description: "Build it" });
    const v = emptyView();
    const view: ChatView = { ...v, workerViews: [helper("a1", 5)], chat: { ...v.chat, messages: [msg("u1", "user", "do it"), msg("a1", "assistant", "Done.", { toolIds: ["call-a1"] })], tools: { "call-a1": agent } } };
    const box = tinyBox();
    const own = createRoot(box);
    const draw = (checked?: Crew["checked"]) => flushSync(() => own.render(<ChatThread view={view} earlier={{ items: [], before: null, loading: false, error: null }} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: CLAUDE_SPEAKER, checked }} />));
    try {
      draw();
      expect(markupOf(box)).not.toContain("Backed by");
      draw([{ agentId: "a1" }]);
      expect(markupOf(box)).toContain("1 helper report");
    } finally { flushSync(() => own.unmount()); await Bun.sleep(20); restore(); } // React's scheduler looks at `window` once more
  });
});
