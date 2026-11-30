import { describe, expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { deliver, draftTargets, emptyDraft, isFirstRun, isLocked, NEW, newUuid, reduceDraft, rememberDraft, restoreDraft, targetNames, type Draft, type DraftAction, type SendDeps } from "../src/web/lib/home.draft.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

// test-only fixtures
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const run = (d: Draft, ...as: DraftAction[]) => as.reduce(reduceDraft, d);
const on = (...ids: string[]): DraftAction => ({ type: "targets", ids });
const type = (text: string): DraftAction => ({ type: "type", text });

describe("target lock", () => {
  test("the first list sets it; a re-sorted list never moves it, typed or not", () => {
    const d = run(emptyDraft(), on("a", "b"));
    expect([d.target, run(d, on("b", "a")).target, run(d, type("go"), on("b", "a")).target]).toEqual(["a", "a", "a"]);
  });

  test("typing locks it, clearing the text unlocks it", () => {
    const d = run(emptyDraft(), on("a", "b"), type("go"));
    expect([isLocked(d), run(d, { type: "pick", id: "b" }).target]).toEqual([true, "a"]);
    expect(run(d, type(""), { type: "pick", id: "b" }).target).toBe("b");
  });

  test("a target that went away has to be chosen again, with the text kept", () => {
    const gone = run(emptyDraft(), on("a", "b"), type("go"), on("b"));
    expect([gone.target, gone.text, isLocked(gone)]).toEqual(["", "go", false]);
    expect(run(gone, on("a", "b")).target).toBe("");
    expect(run(gone, { type: "pick", id: "b" })).toMatchObject({ target: "b", text: "go" });
    expect(run(emptyDraft(), on("a", "b"), { type: "pick", id: "b" }, on("a")).target).toBe("");
  });

  test("text for a new manager never moves to one that appeared meanwhile", () => {
    const d = run(emptyDraft(), on(), { type: "cwd", cwd: "/w/app" }, type("go"));
    expect([d.target, run(d, { type: "cwd", cwd: "/w/x" }).cwd, run(d, on("a")).target]).toEqual([NEW, "/w/app", ""]);
    expect(run(emptyDraft(), on(), on("a")).target).toBe("a");
  });

  test("all managers gone: clearing the text goes back to starting one", () => {
    expect(run(emptyDraft(), on("a"), type("go"), on(), type(""), on()).target).toBe(NEW);
  });

  test("nothing changes while a send is in flight", () => {
    const d = run(emptyDraft(), on("a"), type("go"), { type: "sending" });
    expect(run(d, on("b"), type("x"), { type: "pick", id: "b" })).toEqual(d);
  });
});

describe("deliver", () => {
  const go = async (d: Draft, over: Partial<SendDeps> = {}) => {
    const calls: unknown[] = [];
    const deps: SendDeps = {
      list: async () => ({ managers: [] }),
      start: async (o) => (calls.push(["start", o]), rec("new1")),
      post: async (...a) => void calls.push(["post", ...a]),
      ...over,
    };
    let s = d;
    await deliver(d, (id) => `name-${id}`, (a) => { s = reduceDraft(s, a); }, deps);
    return { s, calls };
  };
  const ready = run(emptyDraft(), on("a", "b"), type("go"));
  const first = run(emptyDraft(), on(), { type: "cwd", cwd: "/w/app" }, type("go"));

  test("sends the text to the locked target with the draft's uuid, then clears it", async () => {
    const { s, calls } = await go(ready);
    expect(calls).toEqual([["post", "a", "go", ready.uuid]]);
    expect(s).toMatchObject({ text: "", target: "a", busy: false, error: null, sent: { id: "a", text: "Sent to name-a" } });
    expect(s.uuid).not.toBe(ready.uuid);
  });

  test("a failed send keeps text, target and uuid, so a retry is the same message; editing makes a new one", async () => {
    const { s } = await go(ready, { post: () => Promise.reject(new ManagersApiError("POST", "/x", 503, "host is down", true)) });
    expect(s).toMatchObject({ text: "go", target: "a", busy: false, uuid: ready.uuid });
    expect(s.error).toBe("Couldn't send to name-a. host is down. Your text is kept. Try again.");
    expect(run(s, type("go!")).uuid).not.toBe(ready.uuid);
  });

  test("no manager: starts one without a prompt, then posts the text to it", async () => {
    const { s, calls } = await go(first);
    expect(calls).toEqual([["start", { cwd: "/w/app" }], ["post", "new1", "go", first.uuid]]);
    expect(s).toMatchObject({ text: "", target: "new1" });
    expect(draftTargets([], s).map((m) => m.id)).toEqual(["new1"]);
    expect(run(s, on("new1")).started).toBeNull();
  });

  test("no text: only starts", async () => {
    const { s, calls } = await go({ ...first, text: "" });
    expect([calls, s.sent?.text]).toEqual([[["start", { cwd: "/w/app" }]], "Started new1"]);
  });

  test("started but not sent: the retry goes to the started manager and starts nothing again", async () => {
    const { s } = await go(first, { post: () => Promise.reject(new Error("offline")) });
    expect(s).toMatchObject({ text: "go", target: "new1", uuid: first.uuid });
    expect(run(s, on()).target).toBe("new1");
    const again = await go(run(s, on("new1")));
    expect(again.calls).toEqual([["post", "new1", "go", first.uuid]]);
  });

  test("a failed start keeps the text and reopens the folder", async () => {
    const { s } = await go(first, { start: () => Promise.reject(new Error("bad cwd")) });
    expect([s.text, s.target, run(s, { type: "cwd", cwd: "/w/ok" }).cwd]).toEqual(["go", NEW, "/w/ok"]);
  });

  test("a manager that exists by now, or a terminal one, never gets the text unasked", async () => {
    const taken = await go(first, { list: async () => ({ managers: [rec("a")] }) });
    expect([taken.calls, taken.s.text, run(taken.s, on("a")).target]).toEqual([[], "go", ""]);
    const term = await go(first, { start: async () => rec("t", { mode: "terminal" }) });
    expect([term.calls, term.s.text, term.s.target]).toEqual([[], "go", "t"]);
  });
});

test("first run: only a host that is down, not stopped by the owner, with no manager known", () => {
  const down = (byOwner = false) => new ManagersApiError("GET", "/api/managers", 503, "down", true, byOwner);
  expect(isFirstRun(undefined, down(), {})).toBe(true);
  expect(isFirstRun(undefined, down(true), {})).toBe(false);
  expect(isFirstRun(undefined, down(), undefined)).toBe(false);
  expect(isFirstRun(undefined, down(), { a: 1 })).toBe(false);
  expect(isFirstRun({ managers: [rec("a")], others: [], max: 3 }, down(), {})).toBe(false);
  expect(isFirstRun(undefined, undefined, {})).toBe(false);
});

test("two managers with one name are told apart; uuids have the v4 shape the server asks for", () => {
  expect(targetNames([rec("abcd-1", { cwd: "/w/app" }), rec("efgh-2", { cwd: "/x/app" }), rec("c", { name: "Night" })])).toEqual({ "abcd-1": "app (abcd)", "efgh-2": "app (efgh)", c: "Night" });
  expect(newUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

describe("a draft kept across leaving Home", () => {
  test("restores the text with its locked target, and forgets it once cleared or sent", () => {
    let d = reduceDraft(emptyDraft(), { type: "targets", ids: ["a", "b"] });
    d = reduceDraft(d, { type: "pick", id: "b" });
    d = reduceDraft(d, { type: "type", text: "ship it" });
    rememberDraft(d);
    const back = restoreDraft();
    expect(back.text).toBe("ship it");
    expect(back.target).toBe("b");
    expect(isLocked(back)).toBe(true);
    rememberDraft(reduceDraft(d, { type: "type", text: "" }));
    expect(restoreDraft().text).toBe("");
    rememberDraft(d);
    rememberDraft(reduceDraft(d, { type: "sent", id: "b", name: "B" }));
    expect(restoreDraft().text).toBe("");
  });
});
