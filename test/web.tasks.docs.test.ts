import { describe, expect, test } from "bun:test";
import { OWNER_REQUEST_WHY, QUOTE_MAX, docActions, docFile, isDocCard, kindLabel, ownerWords, parentLabel, planProgress } from "../src/web/lib/tasks.docs.ts";
import { CHANNEL_LABEL, EXCERPT_MAX, excerpt, inboxAge, suggestTitle, titleProblem, unfiled } from "../src/web/lib/tasks.inbox.ts";
import { REQUEST_TITLE_MAX, type InboxItem } from "../src/tasks/tasks.types.ts";

describe("plan progress", () => {
  test("is steps done of all, only for a plan with steps", () => {
    expect(planProgress({ kind: "plan", subtasks: 7, subtasksDone: 3 })).toEqual({ done: 3, total: 7, pct: 43, text: "3/7" });
    expect(planProgress({ kind: "plan", subtasks: 2, subtasksDone: 2 })?.pct).toBe(100);
    expect(planProgress({ kind: "plan", subtasks: 0, subtasksDone: 0 })).toBeNull();
    for (const kind of [null, "research", "step", "request"] as const) expect(planProgress({ kind, subtasks: 3, subtasksDone: 1 })).toBeNull();
  });
  test("a count out of range is clamped, never past 100%", () => {
    expect(planProgress({ kind: "plan", subtasks: 2, subtasksDone: 5 })).toMatchObject({ done: 2, pct: 100 });
    expect(planProgress({ kind: "plan", subtasks: 2, subtasksDone: -1 })).toMatchObject({ done: 0, pct: 0 });
  });
});

describe("kinds, links and the owner's words", () => {
  test("kind labels and parent links follow the chain request, research, plan, step", () => {
    expect([kindLabel({ kind: "plan" }), kindLabel({ kind: "research" }), kindLabel({ kind: null })]).toEqual(["Plan", "Research", null]);
    expect(parentLabel({ kind: "step", parentId: 3 })).toBe("Plan");
    expect(parentLabel({ kind: "plan", parentId: 3 })).toBe("Research");
    expect(parentLabel({ kind: null, parentId: 3 })).toBe("Parent");
    expect(parentLabel({ kind: "plan", parentId: null })).toBeNull();
    expect([isDocCard({ kind: "plan" }), isDocCard({ kind: "step" })]).toEqual([true, false]);
  });
  test("docFile drops the step key and is null outside documents", () => {
    expect(docFile({ kind: "plan", doc: "docs/plans/a.md" })).toBe("docs/plans/a.md");
    expect(docFile({ kind: "step", doc: "docs/plans/a.md#s1" })).toBeNull();
    expect(docFile({ kind: "research", doc: null })).toBeNull();
  });
  test("owner words come from the filing note, else the body, only on a request, cut to the quote limit", () => {
    const hist = [{ kind: "comment" as const, why: OWNER_REQUEST_WHY, new: "make  the\nlogin faster" }];
    expect(ownerWords({ kind: "request", body: "manager text" }, hist)).toBe("make the login faster");
    expect(ownerWords({ kind: "request", body: "manager text" })).toBe("manager text");
    expect(ownerWords({ kind: "request", body: "" })).toBeNull();
    expect(ownerWords({ kind: null, body: "x" }, hist)).toBeNull();
    const long = ownerWords({ kind: "request", body: "word ".repeat(100) })!;
    expect(long.length).toBeLessThanOrEqual(QUOTE_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
  test("document actions: promote an open research only, close an open document", () => {
    expect(docActions({ kind: "research", status: "todo" })).toEqual({ promote: true, close: true });
    expect(docActions({ kind: "plan", status: "todo" })).toEqual({ promote: false, close: true });
    expect(docActions({ kind: "research", status: "done" })).toEqual({ promote: false, close: false });
    expect(docActions({ kind: null, status: "todo" })).toEqual({ promote: false, close: false });
  });
});

const row = (over: Partial<InboxItem>): InboxItem => ({ id: 1, managerId: "m", project: "p", cwd: "/p", channel: "web", msgUuid: "u", text: "t", at: 1000, state: "open", taskId: null, nudgedAt: null, filedAt: null, filedBy: null, ...over });

describe("inbox helpers", () => {
  test("excerpt flattens whitespace and cuts at a word", () => {
    expect(excerpt("a\n\n b   c")).toBe("a b c");
    const out = excerpt("word ".repeat(100));
    expect(out.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(out.endsWith("…")).toBe(true);
  });
  test("suggestTitle takes the first sentence, within the title limit", () => {
    expect(suggestTitle("Fix the login redirect. Also the footer is broken")).toBe("Fix the login redirect");
    expect(suggestTitle("\n\nAdd https to example.com\nmore")).toBe("Add https to example.com");
    expect(suggestTitle("x".repeat(500)).length).toBeLessThanOrEqual(REQUEST_TITLE_MAX);
    expect(suggestTitle("")).toBe("");
  });
  test("titleProblem mirrors the host's length and word rules", () => {
    expect(titleProblem("Fix the login redirect")).toBeNull();
    expect(titleProblem("too short")).toContain("characters");
    expect(titleProblem("x".repeat(REQUEST_TITLE_MAX + 1))).toContain("characters");
    expect(titleProblem("averyveryverylongsingleword")).toContain("words");
  });
  test("inboxAge and unfiled", () => {
    const now = 10 * 24 * 3_600_000;
    expect([inboxAge(now, now), inboxAge(now - 5 * 60_000, now), inboxAge(now - 3 * 3_600_000, now), inboxAge(now - 2 * 86_400_000, now), inboxAge(now + 5, now)]).toEqual(["just now", "5 min ago", "3 h ago", "2 d ago", "just now"]);
    expect(unfiled([row({ id: 3, at: 30 }), row({ id: 2, at: 20, state: "filed" }), row({ id: 1, at: 10 })]).map((r) => r.id)).toEqual([1, 3]);
    expect(Object.keys(CHANNEL_LABEL).sort()).toEqual(["backfill", "telegram", "web"]);
  });
});
