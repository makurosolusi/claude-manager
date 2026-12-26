import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nextOf } from "../src/board/requests.host.ts";
import type { JourneyStep, JourneyStepState } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { dayOf, resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { sayText, sentenceText } from "../src/web/lib/requests.words.ts";

const NOW = Date.now();
const today = dayOf(NOW);
const step = (state: JourneyStepState, title: string, why?: string): JourneyStep => ({ title, state, ...(why ? { why } : {}) });
const of = (over: Partial<Parameters<typeof nextOf>[0]> & { waiting?: string[]; steps?: JourneyStep[] } = {}) =>
  nextOf({ open: true, state: "paused", hasSteps: true, journey: { waiting: over.waiting ?? [], steps: over.steps ?? [] }, ...over });
const reopen = (why?: string): RequestRow["decision"] => ({ act: "reopen", by: "owner", at: NOW, ...(why ? { why } : {}) });
afterEach(() => { resetRequests(); setCurrentLang("en"); });

describe("whose turn an open request is", () => {
  test("the owner's, with the first thing that waits for him and never a step's reason", () => {
    expect(of({ state: "waiting", waiting: ["Which colour?", "Pick a date"] })).toEqual({ who: "owner", what: "Which colour?" });
    expect(of({ state: "waiting", waiting: ["Try the button (helper jargon)"], steps: [step("waiting", "Try the button", "helper jargon")] })).toEqual({ who: "owner", what: "Try the button" });
  });
  test("the manager's: what was not right, else the stuck, checked or next step", () => {
    const steps = [step("done", "Draw"), step("next", "Ship"), step("checking", "Review"), step("stuck", "Build")];
    expect(of({ steps, decision: reopen("The button is still grey") })).toEqual({ who: "manager", what: "The button is still grey" });
    expect(of({ steps, decision: reopen() })).toEqual({ who: "manager", what: "Build" });
    expect(of({ steps: steps.slice(0, 3) })).toEqual({ who: "manager", what: "Review" });
    expect(of({ steps: steps.slice(0, 2) })).toEqual({ who: "manager", what: "Ship" });
  });
  test("what was not right is said only until a step starts or ends after it", () => {
    const decision = reopen("The button is still grey");
    const open = step("next", "Ship");
    const before = { ...step("done", "Draw"), startedAt: NOW - 2000, endedAt: NOW - 1000 };
    expect(of({ steps: [before, open], decision })).toEqual({ who: "manager", what: "The button is still grey" });
    for (const after of [{ startedAt: NOW + 1000 }, { endedAt: NOW + 1000 }]) {
      expect(of({ steps: [{ ...before, ...after }, open], decision })).toEqual({ who: "manager", what: "Ship" });
      expect(of({ steps: [{ ...before, ...after }], decision })).toEqual({ who: "manager", what: null });
    }
  });
  test("nothing to name when all steps are done or none was filed", () => {
    expect(of({ steps: [step("done", "Draw")] })).toEqual({ who: "manager", what: null });
    expect(of({ hasSteps: false, steps: [step("checking", "The request itself")] })).toEqual({ who: "manager", what: null });
  });
  test("absent while closed, held or worked on", () => {
    expect(of({ open: false, state: "done" })).toBeUndefined();
    for (const state of ["later", "kept", "working"] as const) expect(of({ state, waiting: ["a key"] })).toBeUndefined();
  });
});

const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add a login page", label: null, state: "checking", status: "review", yourCheck: true,
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 3, total: 4, waiting: 0, unverified: false, checked: false,
  last: { at: NOW, text: "Done: Form", tone: "success", say: { key: "done", what: "Form" } }, ...over,
});
const view = (r: RequestRow) => {
  takePage("/p", { days: [{ day: today, rows: [r], talks: [] }], next: null }, today);
  return renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: true, onAsk: () => {} }));
};

describe("what the row says", () => {
  test("one sentence in both languages", () => {
    const rows: [RequestRow, Parameters<typeof sentenceText>[1]][] = [
      [row({ state: "waiting", next: { who: "owner", what: "try it" } }), "waiting"],
      [row(), "checking"],
      [row({ state: "paused" }), "still"],
    ];
    const said = () => rows.map(([r, kind]) => sentenceText(r, kind));
    expect(said()).toEqual(["Waiting for you: try it", "Finished, for you to check", "Nobody is on it. Last: Step done: Form"]);
    setCurrentLang("id");
    expect(said()).toEqual(["Menunggu Anda: try it", "Selesai, tinggal Anda cek", "Belum ada yang mengerjakan. Terakhir: Langkah selesai: Form"]);
  });
  test("done is a step's only while the request is open", () => {
    const e = row().last!;
    expect([sayText(e), sayText(e, true)]).toEqual(["Done: Form", "Step done: Form"]);
    setCurrentLang("id");
    expect([sayText(e), sayText(e, true)]).toEqual(["Selesai: Form", "Langkah selesai: Form"]);
  });
  test("an open row says its sentence once and keeps the progress", () => {
    const html = view(row({ state: "waiting", next: { who: "owner", what: "try it" } }));
    expect(html).toContain('title="Waiting for you: try it"');
    expect(html).toContain("3 of 4");
    expect(html).not.toContain("Step done");
  });
  test("a closed row says its result, never a step's event", () => {
    const html = view(row({ state: "done", status: "done", closedAt: NOW, result: "merged" }));
    expect(html).toContain("in the app now");
    expect(html).not.toContain("Form");
  });
});
