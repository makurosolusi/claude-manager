import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { showsHistory, type Earlier } from "../src/web/components/manager.session.actions.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { WorkerRow } from "../src/web/components/manager.session.worker.row.tsx";
import { costText } from "../src/web/components/managers.cells.tsx";
import { NeedsYouStrip } from "../src/web/components/managers.needs.tsx";
import { SelectBox } from "../src/web/components/project.select.tsx";
import { managerIdOf, withName } from "../src/web/components/shell.breadcrumb.tsx";
import { Input } from "../src/web/components/ui/input.tsx";
import { deliver, emptyDraft } from "../src/web/lib/home.draft.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { NO_ANSWER, sendMessage, whyOf } from "../src/web/lib/managers.client.ts";
import { managerStatus, runningOf } from "../src/web/lib/managers.status.ts";
import { buildTree } from "../src/web/lib/projects.tree.ts";
import { crumbs } from "../src/web/lib/shell.routes.ts";
import { sessionColumns } from "../src/web/pages/sessions.columns.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// test-only fixtures
const noop = () => {};
const ID = "4b0cf840-1111-4222-8333-444455556666";
const rec = (o: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/w/app", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: "/t.jsonl",
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...o,
});
const worker = (o: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t1", agentId: "a", type: "coder", description: "Fix it", status: "running", by: null, startedAt: "2026-11-28T10:00:00Z", lastTool: null, unsafe: false, transcriptPath: null, ...o });
const earlier = (o: Partial<Earlier> = {}): Earlier => ({ items: [], before: undefined, loading: false, error: null, ...o });
const NOW = Date.parse("2026-11-28T10:10:00Z");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); closeManagersSocket(); });

describe("a manager with workers running", () => {
  test("says it waits for them; a paused or ended worker does not count", () => {
    expect(managerStatus(rec(), NOW, runningOf([worker(), worker({ taskId: "t2" }), worker({ status: "paused" }), worker({ status: "stopped" })]))).toMatchObject({ key: "idle", label: "Waiting for 2 workers" });
    expect(managerStatus(rec(), NOW, 1).label).toBe("Waiting for 1 worker");
    expect(managerStatus(rec(), NOW, 0).label).toBe("Idle");
    expect(managerStatus(rec({ status: "needs_you" }), NOW, 2).label).toBe("Needs you");
  });
});

describe("cost", () => {
  test("is today's spend from the database, and unknown is not $0.00", () => {
    expect(costText(0.68)).toBe("est. $0.68 today");
    expect(costText(undefined)).toBe("—");
  });
  test("the manager page shows it after a host restart emptied the chat", () => {
    const head = (spentTodayUsd?: number) => renderToStaticMarkup(createElement(SessionHeader, {
      manager: rec(), costUsd: 0, running: true, readOnly: false, busy: null, onInterrupt: noop, onStop: noop, onResume: noop, onPin: noop, onRename: noop, onForget: noop, onMode: noop,
      smart: { spentTodayUsd, modelBusy: false, modelError: null, onModel: noop },
    }));
    expect(head(0.68)).toContain("est. $0.68 today");
    expect(head()).not.toContain("$0.00");
    // Phones: the buttons have their own row and the badge is hidden, so the name is readable.
    expect(head(1)).toContain("max-sm:flex-wrap");
    expect(head(1)).toMatch(/<span class="max-sm:hidden"><span[^>]*>.*?Default for this project/);
  });
});

describe("chat after a host restart", () => {
  test("loads the newest history by itself, once, and only when the live chat is empty", () => {
    const base = { ready: true, hasTranscript: true, messages: 0, earlier: earlier() };
    expect(showsHistory(base)).toBe(true);
    for (const o of [{ ready: false }, { hasTranscript: false }, { messages: 1 }, { earlier: earlier({ loading: true }) }, { earlier: earlier({ before: null }) }, { earlier: earlier({ before: 10 }) }, { earlier: earlier({ error: "x" }) }]) {
      expect(showsHistory({ ...base, ...o })).toBe(false);
    }
  });
  test("never says No messages yet while there is a transcript to read", () => {
    const list = (o: { hasTranscript: boolean; before: number | null | undefined }) => renderToStaticMarkup(createElement(MessageList, {
      view: emptyView(), earlier: earlier({ before: o.before }), onLoadEarlier: noop, pending: [], onDismissPending: noop, hasTranscript: o.hasTranscript,
    }));
    expect(list({ hasTranscript: true, before: undefined })).not.toContain("No messages yet");
    expect(list({ hasTranscript: false, before: undefined })).toContain("No messages yet");
    expect(list({ hasTranscript: true, before: null })).toContain("No messages yet");
  });
});

describe("plain words", () => {
  test("a send that got no answer names no request", async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" });
      throw new Error("Failed to fetch");
    }) as unknown as typeof fetch;
    const err = await sendMessage(ID, "hi").catch((e: unknown) => e);
    expect(whyOf(err)).toBe(NO_ANSWER);
    const said: string[] = [];
    await deliver({ ...emptyDraft(), target: ID, text: "hi" }, () => "Login", (a) => { if (a.type === "failed") said.push(a.error); });
    expect(said).toEqual(["Couldn't send to Login. The dashboard did not answer. Your text is kept. Try again."]);
  });
  test("the trail shows the manager's name, other pages keep theirs", () => {
    expect(withName(crumbs(`/managers/${ID}`), "Payments").map((c) => c.label)).toEqual(["Managers", "Payments"]);
    expect(withName(crumbs(`/managers/${ID}`), null).at(-1)!.label).toBe(ID);
    expect(managerIdOf(`/managers/${ID}`)).toBe(ID);
    expect([managerIdOf("/managers/budget"), managerIdOf("/managers/needs-you"), managerIdOf("/agents/coder")]).toEqual([null, null, null]);
  });
  test("Needs you names the manager as the owner did, else its folder", () => {
    const strip = (o: Partial<ManagerRecord>) => renderToStaticMarkup(createElement(NeedsYouStrip, {
      approvals: [], requests: [], managers: [rec({ status: "needs_you", ...o })], deviceNames: {}, canWrite: true, onAnswered: noop,
    }));
    expect(strip({ name: "Checkout" })).toContain("Checkout");
    expect(strip({})).toContain("app");
  });
});

describe("first QA round", () => {
  test("each worker's buttons say which worker", () => {
    const html = renderToStaticMarkup(createElement(WorkerRow, { worker: worker(), readOnly: false, busy: false, note: undefined, onAct: noop, onMessage: noop }));
    for (const verb of ["Pause", "Stop"]) expect(html).toContain(`aria-label="${verb} coder: Fix it"`);
    expect(html).toContain('aria-label="Message via manager: coder: Fix it"');
  });
  test("Sessions: the columns that pushed the titles out wait for a wide screen", () => {
    const wide = sessionColumns(NOW).filter((c) => c.hideBelow === "wide").map((c) => c.id);
    expect(wide).toEqual(["cache", "started", "duration"]);
  });
  test("phone targets: inputs, and the whole padded label of a row checkbox", () => {
    expect(renderToStaticMarkup(createElement(Input, {}))).toContain("max-sm:min-h-11");
    expect(renderToStaticMarkup(createElement(SelectBox, { state: "none", label: "Select x", onPick: noop }))).toMatch(/^<label class="[^"]*max-sm:p-3[^"]*"><input/);
  });
});

test("privacy mode's project names build the same tree", () => {
  const p = (project: string) => ({ project, path_display: project, name: project, parent: "", kind: "project", repo: null, hidden: false, sessions: 1, requests: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 1, unpriced: 0, last_ts: null }) as never;
  const tree = buildTree([p("~/work/a"), p("~/work/b")], { key: "cost", dir: "desc" }, true);
  expect(tree[0]).toMatchObject({ path: "~/work", display: "~/work" });
  expect(tree[0]!.paths.sort()).toEqual(["~/work/a", "~/work/b"]);
});
