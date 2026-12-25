// The Managers page in Indonesian: its parts render with no English left in text, labels, tooltips or placeholders.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { OutsideSession } from "../src/managers/outside.sessions.ts";
import { HostDown } from "../src/web/components/manager.session.states.tsx";
import { AutopilotSwitch } from "../src/web/components/managers.autopilot.tsx";
import { RowDialogs } from "../src/web/components/managers.dialogs.tsx";
import { FailurePanel } from "../src/web/components/managers.failure.tsx";
import { NeedsYouStrip } from "../src/web/components/managers.needs.tsx";
import { NewManagerDialog } from "../src/web/components/managers.new.dialog.tsx";
import { NewManagerFields, OTHER } from "../src/web/components/managers.new.form.tsx";
import { OtherSessions } from "../src/web/components/managers.others.tsx";
import { HostDownPanel, ListSkeleton, ReconnectBanner } from "../src/web/components/managers.states.tsx";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { HOST_DOWN_SAY } from "../src/web/lib/host.down.ts";

const ENGLISH = /\b(the|and|of|to|is|are|not|you|your|no|new|start|open|from|with|this|it|cost|today|now|working|managers|helpers|project|source|search|cancel|close|running|saved|older|copy|continue|loading|rename|name|message|activity|actions|live|settings|peek|here)\b/i;

/** What a person reads or hears: the text and the labelling attributes, without code samples. */
const spoken = (html: string): string => {
  const attrs = [...html.matchAll(/(?:aria-label|title|placeholder)="([^"]*)"/g)].map((m) => m[1]);
  // "Managers", "Live sessions" and "Settings", written like that, are menu, page and section names: English in both languages.
  return [html.replace(/<code[^>]*>.*?<\/code>/g, " ").replace(/`[^`]*`/g, " ").replace(/<[^>]*>/g, " "), ...attrs].join(" ").replace(/\b(?:Managers|Live sessions|Settings)\b/g, " ");
};
const render = <P extends object>(c: FunctionComponent<P>, props: P): string => renderToStaticMarkup(createElement(c, props));

const noop = () => {};
const rec = (id: string, over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd: `/Users/dev/code/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, exit: null, restarts: [], ...over,
});
const outside: OutsideSession = {
  sessionId: "s1", title: "Rapikan", cwd: "/Users/dev/code/zed", source: "both", alive: true, status: "busy", agentId: "ab12", lastTs: null, continueOptions: ["fork"], mainAgent: null, kind: "session", workers: 0,
};
const view = (over: Partial<ManagersViewState> = {}) => render(ManagersView, {
  live: { data: { managers: [rec("alfa"), rec("beta", { status: "suspended" })], others: [outside], max: 3 }, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: noop },
  approvals: [], requests: [], deviceNames: {}, canWrite: true, readOnly: true, hostBusy: false, busyId: null, otherFail: null,
  onStartHost: noop, onNew: noop, onContinue: noop, onAnswered: noop, ...over,
});

beforeEach(() => setCurrentLang("id"));
afterEach(() => setCurrentLang("en"));

describe("the Managers page in Indonesian", () => {
  test("no part of the page is left in English", () => {
    const parts: Record<string, string> = {
      page: view(),
      empty: view({ live: { data: { managers: [], others: [], max: 3 }, error: undefined, loading: false, connected: false, summaries: {}, health: {}, reload: noop } }),
      down: render(HostDownPanel, { cause: HOST_DOWN_SAY().cannotLoad, canWrite: true, busy: false, onStart: noop, stoppedByOwner: true }),
      skeleton: render(ListSkeleton, {}),
      reconnect: render(ReconnectBanner, {}),
      rename: render(RowDialogs, { asking: { kind: "rename", m: rec("alfa", { name: "Alfa" }), workers: 0 }, ctl: {} as never, onClose: noop }),
      dialog: render(NewManagerDialog, { open: true, onClose: noop, managers: [], since: "", range: "7d", onStarted: noop }),
      fields: render(NewManagerFields, { values: { choice: OTHER, other: "", agent: "manager", prompt: "" }, projects: [], onChange: noop, division: "x" }),
      failure: render(FailurePanel, { fail: { text: "Penuh.", idleId: "a", cap: true, fork: true }, busy: false, onSuspend: noop, onFork: noop }),
      others: render(OtherSessions, { others: [{ ...outside, stalledWorkers: 2 }], canWrite: true, busyId: null, fail: null, onContinue: noop }),
      autopilot: render(AutopilotSwitch, { on: true, busy: false, readOnly: false, onChange: noop }),
      needs: render(NeedsYouStrip, { approvals: [], requests: [], managers: [rec("alfa", { status: "needs_you" })], deviceNames: {}, canWrite: true, onAnswered: noop }),
    };
    for (const [part, html] of Object.entries(parts)) expect([part, spoken(html).match(ENGLISH)?.[0] ?? null]).toEqual([part, null]);
  });

  test("a stopped background service is one plain message with one start button", () => {
    const why = HOST_DOWN_SAY().cannotLoad;
    const html = render(HostDown, { cause: why, canStart: true, onStarted: noop });
    expect(spoken(html)).toContain(why);
    expect(spoken(html)).not.toContain("tidak berjalan:");
    expect(html.match(/>Jalankan</g)).toHaveLength(1);
  });
});
