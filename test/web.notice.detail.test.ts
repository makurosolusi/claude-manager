import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { AuditRow, PolicyResponse } from "../src/server/policy.types.ts";
import type { RequestView } from "../src/server/policy.requests.api.ts";
import { NoticeDetails } from "../src/web/components/notice.row.tsx";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { answerRows, approvalAnswer, changeText, policyAnswer, PROTECTION_HREF } from "../src/web/lib/answer.detail.ts";
import { actionSentence, chatHref, detailsText, groupNotices, LOG_DETAIL_NOTE, notRecorded, outcomeOf, ruleOf, unknownAgent, whoOf } from "../src/web/lib/notice.detail.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

const NOT_RECORDED = notRecorded("en");
const UNKNOWN_AGENT = unknownAgent("en");

// test-only rows
const row = (o: Partial<AuditRow> = {}): AuditRow => ({
  id: "r1", ts: "2026-12-05T10:00:00.000Z", session_id: "s1", role: "releaser", tool: "Bash", cap: "delete", decision: "notice", rule: "notice:delete", mode: "default",
  detail: { project: "/Users/x/claude-smart-model", target: "dist/qa", command: "rm -rf dist/qa", tool: "Bash" }, ...o,
});

describe("What happened rows", () => {
  test("sentences name the target and the project", () => {
    expect(actionSentence(row())).toBe("Deleted folder `dist/qa` in claude-smart-model");
    expect(actionSentence(row({ cap: "push", rule: "notice:push", detail: { project: "/p/app", command: "git push origin main" } }))).toBe("Pushed or published `git push origin main` in app");
    expect(actionSentence(row({ cap: "mcp", decision: "allow", rule: "main:cm-tools", role: "manager", detail: { tool: "mcp__cm__app_change" } }))).toBe("Used `mcp__cm__app_change`");
    expect(actionSentence(row({ decision: "deny", rule: "role:releaser.delete" }))).toBe("Tried to delete folder `dist/qa` in claude-smart-model");
    expect(actionSentence(row({ decision: "ask", rule: "protect:delete" }))).toBe("Asked to delete folder `dist/qa` in claude-smart-model");
  });

  test("a changed setting is named as in Settings, with its key in the value's title", () => {
    const change = row({ cap: "control", role: "main", rule: "manager-change:config.ownerLanguage", detail: { agent: "manager" } });
    expect(actionSentence(change)).toContain("changed the setting Managers write to me in");
    expect(actionSentence(change)).not.toContain("ownerLanguage");
    const html = renderToStaticMarkup(createElement(NoticeDetails, { group: { row: change, count: 1, ids: ["r1"] } }));
    expect(html).toContain('title="ownerLanguage"');
  });

  test("an old row without detail keeps its sentence and says details weren't recorded", () => {
    const old = row({ detail: null });
    expect(actionSentence(old)).toBe("Rex deleted a folder");
    expect(detailsText(old)).toContain(NOT_RECORDED);
    const html = renderToStaticMarkup(createElement(NoticeDetails, { group: { row: old, count: 1, ids: ["r1"] }, full: true }));
    expect(html).toContain(NOT_RECORDED.replace("'", "&#x27;"));
  });

  const step = (command: string, o: Partial<AuditRow> = {}) =>
    row({ role: "browser", cap: "browser", decision: "allow", rule: `browser:${command.split(" ")[0]}`, detail: { agent: "coder", target: "example.com", command }, ...o });

  test("a browser step says what was done and where, allowed, denied or failed, in both languages", () => {
    const rows = [
      step("screenshot admin b-aaaa-1"),
      step("click admin b-aaaa-1 paused denied", { decision: "deny" }),
      step("press admin b-aaaa-1 timeout error"),
    ];
    try {
      expect(rows.map(actionSentence)).toEqual([
        "Took a screenshot on example.com", "Clicked on example.com — held: you had control", "Pressed a key on example.com — timed out",
      ]);
      setCurrentLang("id");
      expect(rows.map(actionSentence)).toEqual([
        "Mengambil gambar layar di example.com", "Mengeklik di example.com — ditahan: Anda sedang memegang kendali", "Menekan tombol di example.com — waktu habis",
      ]);
    } finally {
      setCurrentLang("en");
    }
  });

  test("equal browser steps group; a different verb, place or ending never does", () => {
    const rows = [
      step("click admin b-aaaa-1"), step("click admin b-aaaa-1"), step("fill admin b-aaaa-1"),
      step("fill admin b-aaaa-1", { detail: { agent: "coder", target: "other.test", command: "fill admin b-aaaa-1" } }),
      step("fill admin b-aaaa-1 error"),
    ];
    expect(groupNotices(rows).map((g) => g.count)).toEqual([2, 1, 1, 1]);
  });

  test("outcome, rule and who decided", () => {
    expect(outcomeOf(row()).label).toBe("Allowed");
    expect(outcomeOf(row({ decision: "deny", rule: "role:releaser.delete" }))).toEqual({ label: "Blocked", tone: "danger" });
    expect(outcomeOf(row({ decision: "deny", rule: "to-manager:protect:delete" })).label).toBe("Sent to its manager");
    expect(outcomeOf(row({ decision: "ask" })).label).toBe("Asked you");
    expect(ruleOf("role:coder.delete")).toEqual({ chip: "coder · Delete folders", by: "Your rule on the Protection page" });
    expect(ruleOf("protect:push").chip).toBe("Protection · Push and publish");
    expect(ruleOf("unattended:protect:push").by).toContain("Autopilot");
    expect(ruleOf("owner-order").by).toBe("You, in chat");
    // Rules outside the matrix read in plain words too; an id nobody mapped never shows raw (T-6).
    expect(ruleOf("secret-exec:GH_TOKEN").chip).toBe("Secret used");
    expect(ruleOf("worker:answer-approval").chip).toBe("Built-in guard");
    expect(ruleOf("hook-error:audit").chip).toBe("Hook error");
    for (const raw of ["unknown-tool", "browser:open", "process-stop", "app-quit:ask", "telegram-send:sent", "agent:owner-channel", "some-future:rule"]) {
      expect(ruleOf(raw).chip).not.toContain(":");
      expect(ruleOf(raw).chip).not.toBe(raw);
    }
  });

  test("who: the agent's own name, the row as its role, and a plain phrase for an unknown agent", () => {
    expect(whoOf(row())).toEqual({ name: "Rex", face: "releaser" });
    expect(whoOf(row({ role: "unknown", detail: { agent: "general-purpose" } }))).toEqual({ name: "general-purpose", face: "general-purpose", role: "not in your agents" });
    expect(whoOf(row({ role: "unknown", detail: null })).name).toBe(UNKNOWN_AGENT);
    expect(whoOf(row({ role: "manager", rule: "manager-change:managers.start", detail: { agent: "frontend-manager" } }))).toEqual({ name: `${managerPersona("frontend").nickname} (frontend manager)`, face: "frontend-manager" });
    expect(whoOf(row({ role: "manager", rule: "manager-change:managers.start", detail: null })).name).toBe("A manager");
  });

  test("Open chat goes to the manager when there is one, else the session", () => {
    expect(chatHref(row({ detail: { manager: "m1" } }))).toBe("#/managers/m1");
    expect(chatHref(row())).toBe("#/sessions/s1");
    expect(chatHref(row({ session_id: null, detail: null }))).toBeNull();
  });

  test("identical neighbours group with a count; a different target breaks the run", () => {
    const g = groupNotices([row({ id: "a" }), row({ id: "b" }), row({ id: "c" }), row({ id: "d", detail: { target: "build" } }), row({ id: "e" })]);
    expect(g.map((x) => [x.row.id, x.count])).toEqual([["a", 3], ["d", 1], ["e", 1]]);
    const html = renderToStaticMarkup(createElement(NoticeDetails, { group: g[0]!, full: true }));
    expect(html).toContain("×3");
    expect(html).toContain("dist/qa");
    expect(html).toContain("Copy details");
  });

  test("a row built from fields is in Indonesian once the language changes", () => {
    setCurrentLang("id");
    try {
      expect(actionSentence(row())).toBe("Menghapus folder `dist/qa` di claude-smart-model");
      expect(actionSentence(row({ detail: null }))).toBe("Rex menghapus folder");
      expect(ruleOf("role:coder.delete")).toEqual({ chip: "coder · Menghapus folder", by: "Aturan Anda di halaman Protection" });
      const html = renderToStaticMarkup(createElement(NoticeDetails, { group: { row: row(), count: 2, ids: ["a", "b"] }, full: true }));
      for (const t of ["Diizinkan", "Sasaran", "2 kali berturut-turut", "Salin rincian", "Buka chat"]) expect(html).toContain(t);
      expect(LOG_DETAIL_NOTE.off).toContain("tidak dicatat");
    } finally {
      setCurrentLang("en");
    }
  });

  test("the subtitle follows logDetail", () => {
    expect(LOG_DETAIL_NOTE.full).toContain("command");
    expect(LOG_DETAIL_NOTE.basic).toContain("commands are not");
    expect(LOG_DETAIL_NOTE.off).toContain("not recorded");
  });
});

describe("Your answers rows", () => {
  const req = (o: Partial<RequestView> = {}): RequestView => ({
    id: "q1", createdAt: "2026-11-29T10:00:00.000Z", source: "manager", managerId: "m1", changes: [{ row: "coder", capability: "agents", decision: "allow" }],
    reasons: ["needs to fan out"], count: 1, status: "approved", answer: "approve", answeredAt: "2026-11-29T10:05:00.000Z", ...o,
  });
  const policy = (decision: string, scope = "user") => ({
    rows: [{ row: "coder", kind: "preset", cells: { agents: { decision, source: "override" } } }], config: { scope, projectDir: "/p/app" },
  }) as unknown as PolicyResponse;

  test("plain words instead of policy keys", () => {
    expect(changeText({ row: "coder", capability: "agents", decision: "allow" })).toBe("Let coder start other agents (helpers)");
    expect(changeText({ row: "unknown", capability: "shell", decision: "allow" })).toBe("Let an unrecognised agent run shell commands");
    expect(changeText({ row: "coder", capability: "web", decision: "deny" })).toBe("Stop coder from being able to use the web");
  });

  test("answer, scope, still in effect and a link to change it", () => {
    const a = policyAnswer(req(), policy("allow"));
    expect([a.who.name, a.what, a.answer, a.scope, a.effect.active, a.effect.href]).toEqual(["coder", "Let coder start other agents (helpers)", "Always", "Everywhere", true, PROTECTION_HREF]);
    expect(policyAnswer(req(), policy("ask")).effect.text).toBe("No longer in effect: changed since");
    expect(policyAnswer(req(), policy("allow", "project")).scope).toBe("This project");
    expect(policyAnswer(req({ status: "denied", answer: "deny" }), policy("ask")).answer).toBe("Denied");
    const until = "2026-11-30T10:00:00.000Z";
    expect(policyAnswer(req({ answer: "temporary", temporary: { until, from: {} } }), policy("allow"), Date.parse(until) + 1).effect.active).toBe(false);
  });

  test("an unknown agent is named, with why, when the request carries its type; else a plain phrase and the not-recorded note", () => {
    const named = policyAnswer(req({ changes: [{ row: "unknown", capability: "shell", decision: "allow" }], blocked: { worker: "general-purpose", tool: "Bash" } }), undefined);
    expect(named.who.name).toBe("general-purpose");
    expect(named.who.why).toContain("not one of your agents");
    const bare = policyAnswer(req({ managerId: undefined, changes: [{ row: "unknown", capability: "shell", decision: "allow" }] }), undefined);
    expect([bare.who.name, bare.partial]).toEqual([UNKNOWN_AGENT, true]);
  });

  test("approvals: once, always, denied; newest first", () => {
    const appr = (o: Partial<Approval>): Approval => ({
      id: "a1", managerId: "m1", requestId: "r", tool: "Bash", kind: "tool", input: { command: "git push" }, createdAt: "2026-11-29T09:00:00.000Z",
      expiresAt: null, status: "allowed", by: "loopback", answeredAt: "2026-11-29T11:00:00.000Z", ...o,
    });
    const once = approvalAnswer(appr({}), {});
    expect([once.answer, once.scope, once.what]).toEqual(["Allowed once", "This chat", "Use Bash: git push"]);
    expect(approvalAnswer(appr({ always: true }), {}).scope).toBe("This project");
    expect(approvalAnswer(appr({ status: "denied" }), {}).answer).toBe("Denied");
    expect(answerRows([appr({})], [req()], {}, undefined).map((r) => r.kind)).toEqual(["approval", "policy"]);
  });
});
