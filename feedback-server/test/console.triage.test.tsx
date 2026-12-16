import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VIEWS } from "../console/src/App.tsx";
import { BulkBar } from "../console/src/components/BulkBar.tsx";
import { CleanSuggestions, suggestionFilter } from "../console/src/components/CleanSuggestions.tsx";
import { ItemFilters } from "../console/src/components/ItemFilters.tsx";
import { auditLine } from "../console/src/components/ItemAudit.tsx";
import { ItemsTable } from "../console/src/components/ItemsTable.tsx";
import { ItemTriage, ruleFrom } from "../console/src/components/ItemTriage.tsx";
import { RuleForm, ruleBody } from "../console/src/components/RuleForm.tsx";
import { describeRule } from "../console/src/components/RulesView.tsx";
import { barPercent, StatTable } from "../console/src/components/StatsView.tsx";
import { mergeSelected, type ToastInput } from "../console/src/lib/actions.ts";
import { ApiContext, type Api } from "../console/src/lib/api.ts";
import { filterBody } from "../console/src/lib/query.ts";
import { EMPTY_FILTER, type Item } from "../console/src/lib/types.ts";

// test-only fixtures
const item = (over: Partial<Item> = {}): Item => ({
  id: 7, kind: "bug", title: "doctor stops", status: "new", project: "demo", machine: "laptop", cmVersion: "3.22.1", os: "darwin", count: 2, labels: [],
  note: null, claimedBy: null, claimedAt: null, trashedAt: null, createdAt: 1, updatedAt: 2, groupId: null, category: null, priority: null, assignedTo: null, ...over,
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => {};

function fakeApi(fail?: Error) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const api: Api = {
    call: async <T,>(method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      if (fail) throw fail;
      return { merged: 2, count: 5 } as T;
    },
    text: async () => "",
    post: async <T,>() => ({}) as T,
  };
  return { api, calls };
}

describe("triage in the list", () => {
  test("rows show category, priority, assignee and group", () => {
    const out = html(<ItemsTable items={[item({ category: "crash", priority: "p1", assignedTo: "alice", groupId: 3 })]} selected={new Set()} onToggle={noop} onToggleAll={noop} onOpen={noop} />);
    for (const t of ["crash", "p1", "alice", "#3", "Category", "Priority", "Assignee", "Group"]) expect(out).toContain(t);
  });
  test("the filters offer category, priority, assignee and group, and they reach the request body", () => {
    const out = html(<ItemFilters filter={EMPTY_FILTER} onFilter={noop} />);
    for (const l of ["Category", "Priority", "Assignee", "Group"]) expect(out).toContain(`aria-label="${l}"`);
    expect(filterBody({ ...EMPTY_FILTER, category: "ui", priority: "p2", assignedTo: "bob", groupId: "4" })).toEqual({ category: "ui", priority: "p2", assignedTo: "bob", groupId: "4" });
  });
  test("the bulk bar offers Merge for two or more and Not spam", () => {
    const one = html(<BulkBar count={1} mode="list" onRun={noop} onClear={noop} />);
    expect(one).toMatch(/<button[^>]*disabled=""[^>]*>Merge<\/button>/);
    expect(html(<BulkBar count={2} mode="list" onRun={noop} onClear={noop} />)).not.toMatch(/<button[^>]*disabled=""[^>]*>Merge<\/button>/);
    expect(one).toContain("Not spam");
  });
  test("merge folds the selection into the lowest id", async () => {
    const { api, calls } = fakeApi();
    const toasts: ToastInput[] = [];
    let reloaded = 0;
    await mergeSelected(api, [9, 4, 6], (t) => toasts.push(t), () => reloaded++);
    expect(calls).toEqual([{ method: "POST", path: "/v1/admin/items/merge", body: { into: 4, ids: [6, 9] } }]);
    expect(toasts[0]!.text).toContain("#4");
    expect(reloaded).toBe(1);
    await mergeSelected(api, [4], noop, noop);
    expect(calls.length).toBe(1);
  });
  test("a failed merge shows an error toast and does not reload", async () => {
    const { api } = fakeApi(new Error("items of different projects cannot be merged"));
    const toasts: ToastInput[] = [];
    let reloaded = 0;
    await mergeSelected(api, [1, 2], (t) => toasts.push(t), () => reloaded++);
    expect(toasts[0]).toMatchObject({ tone: "error", text: "items of different projects cannot be merged" });
    expect(reloaded).toBe(0);
  });
});

describe("rules", () => {
  test("ruleBody leaves out empty fields", () => {
    const m = { project: " demo ", kind: "", textContains: "", category: "" };
    const a = { category: "", priority: "p1", assign: "", label: "" };
    expect(ruleBody(m, a, false)).toEqual({ match: { project: "demo" }, action: { priority: "p1" } });
    expect(ruleBody(m, { ...a, priority: "" }, true).action).toEqual({ status: "spam" });
  });
  test("an item suggests a rule from its project, kind, category and priority", () => {
    expect(ruleFrom(item({ category: "perf", priority: "p1", assignedTo: "me" }))).toEqual({ match: { project: "demo", kind: "bug", category: "perf" }, action: { priority: "p1", assign: "me" } });
    expect(ruleFrom(item({ project: "" })).match).toEqual({ kind: "bug" });
  });
  test("the form is prefilled from an item, so one click makes the rule; empty it cannot be made", () => {
    const { api } = fakeApi();
    const filled = html(<ApiContext.Provider value={api}><RuleForm initial={ruleFrom(item({ priority: "p1" }))} onCreated={noop} /></ApiContext.Provider>);
    expect(filled).toContain('value="demo"');
    expect(filled).not.toMatch(/<button[^>]*disabled=""[^>]*>Create rule<\/button>/);
    const empty = html(<ApiContext.Provider value={api}><RuleForm onCreated={noop} /></ApiContext.Provider>);
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>Create rule<\/button>/);
  });
  test("the item detail offers the rule button, and a rule reads as text", () => {
    const { api } = fakeApi();
    expect(html(<ApiContext.Provider value={api}><ItemTriage item={item()} onChange={noop} /></ApiContext.Provider>)).toContain("Make a rule like this");
    expect(describeRule({ project: "demo", kind: "bug" }, { priority: "p1" })).toBe("project demo, kind bug → priority p1");
  });
});

describe("stats, audit and suggestions", () => {
  test("bars scale to the largest value with a sliver for non-zero", () => {
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(1, 1000)).toBe(2);
    expect(barPercent(3, 0)).toBe(0);
  });
  test("a stat table shows the 7 and 30 day counts as text", () => {
    const out = html(<StatTable title="By status" rows={[{ key: "new", d7: 2, d30: 9 }, { key: "", d7: 0, d30: 1 }]} />);
    expect(out).toContain("By status");
    expect(out).toContain("2 · 9");
    expect(out).toContain("(none)");
    expect(html(<StatTable title="By project" rows={[]} />)).toContain("Nothing in the last 30 days.");
  });
  test("an audit line is plain text with time, actor, action and detail", () => {
    expect(auditLine({ id: 1, at: Date.UTC(2026, 11, 1, 10, 30), actor: "rule:3", itemId: 7, action: "rule", detail: { action: { priority: "p1" } } })).toBe('2026-12-01 10:30  rule:3  rule  {"action":{"priority":"p1"}}');
  });
  test("a suggestion becomes a clean filter, and the list is empty before it loads", () => {
    expect(suggestionFilter({ id: "spam-old", label: "x", count: 3, filter: { status: "spam", olderThanDays: 14 } })).toEqual({ ...EMPTY_FILTER, status: "spam", olderThanDays: "14" });
    const { api } = fakeApi();
    expect(html(<ApiContext.Provider value={api}><CleanSuggestions onPick={noop} /></ApiContext.Provider>)).toBe("");
  });
  test("the navigation has Rules and Stats", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(expect.arrayContaining(["rules", "stats", "clean"]));
  });
});
