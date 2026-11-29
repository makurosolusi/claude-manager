import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PolicyResponse, SleepView } from "../src/server/policy.types.ts";
import { PolicySleep } from "../src/web/components/policy.sleep.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clockOf, defaultWake, sleepBanner, sleepBlocker, timeLeft } from "../src/web/lib/policy.status.ts";
import { fetchSleepReport, startSleep, wakeUp } from "../src/web/lib/policy.write.ts";

const NOW = new Date("2026-11-28T22:00:00");
const iso = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const counts = { decisions: 3, escalations: 1, queued: 2, continues: 4 };
const view = (state: SleepView["state"], over: Partial<SleepView> = {}): SleepView => ({
  state, since: iso(-1), until: iso(8), projectDir: "/work/acme", maxContinues: 10, counts, sessions: [], ...over,
});
const policy = (over: Partial<PolicyResponse> = {}): PolicyResponse => ({
  status: "enforced", reasons: [], rows: [], settings_path: "/s", hook_command: "x", hook_source: "binary", can_apply: true,
  installed_scopes: ["user"], warnings: [], audit_summary: [], sleep: null, etag: "e1",
  config: { enabled: true, preset: "balanced", scope: "user", overrides: {}, escalate: true },
  ...over,
});

test("sleepBanner: null without a sleep; asleep, expired and ended variants", () => {
  expect(sleepBanner(null, false)).toBeNull();
  expect(sleepBanner(policy(), false)).toBeNull();
  const asleep = sleepBanner(policy({ sleep: view("asleep") }), false)!;
  expect(asleep).toMatchObject({ tone: "info", cta: { label: "Wake up", action: "wake", href: "#/policy" } });
  expect(asleep.text).toBe(`Sleep mode until ${clockOf(iso(8))} — the manager decides; owner-only actions are queued unless Push is set to Allow.`);
  expect(sleepBanner(policy({ sleep: view("expired") }), false)).toMatchObject({
    tone: "warning", text: "Sleep ended; prompts are still denied.", cta: { label: "Finish wake-up", action: "finish" },
  });
  const ended = sleepBanner(policy({ sleep: view("ended", { endedAt: iso(0) }) }), false)!;
  expect(ended.tone).toBe("success");
  expect(ended.text).toBe(`While you slept (${clockOf(iso(-1))}–${clockOf(iso(0))}): 3 decisions, 1 escalation, 2 actions queued for you.`);
  expect(ended.cta).toEqual({ label: "Open report", action: "report", href: "#/policy?sleep=report" });
});

test("sleepBanner read-only: same text, no button, CLI hint for asleep and expired; the report link stays", () => {
  for (const state of ["asleep", "expired"] as const) {
    const b = sleepBanner(policy({ sleep: view(state) }), true)!;
    expect(b.cta).toBeNull();
    expect(b.hint).toBe("Run: claude-manager sleep off");
  }
  expect(sleepBanner(policy({ sleep: view("ended", { endedAt: iso(0) }) }), true)!.cta?.action).toBe("report");
});

test("sleepBlocker: one fix line per disabled state, null when sleep can start", () => {
  expect(sleepBlocker(policy())).toBeNull();
  expect(sleepBlocker(policy({ can_apply: false }))).toContain("installed binary");
  expect(sleepBlocker(policy({ status: "not_set_up", config: null }))).toContain("Set up a policy");
  expect(sleepBlocker(policy({ status: "disabled" }))).toContain("Turn the policy on");
  expect(sleepBlocker(policy({ status: "drift" }))).toContain("Repair the policy");
  const cfg = (c: object) => policy({ config: { enabled: true, preset: "balanced", scope: "user", overrides: {}, escalate: true, ...c } });
  expect(sleepBlocker(cfg({ escalate: false }))).toBe("Turn escalation on to use sleep mode");
  expect(sleepBlocker(cfg({ escalate: null }))).toBe("Turn escalation on to use sleep mode");
  expect(sleepBlocker(cfg({ preset: "autonomous" }))).toBe("Switch to Balanced to use sleep mode");
  expect(sleepBlocker(cfg({ scope: "project" }))).toContain("user scope");
});

test("timeLeft and defaultWake", () => {
  expect(timeLeft(iso(3.2), NOW.getTime())).toBe("3h 12m");
  expect(timeLeft(iso(0.25), NOW.getTime())).toBe("15m");
  expect(timeLeft(iso(-1), NOW.getTime())).toBe("under a minute");
  expect(defaultWake(new Date("2026-11-28T22:03:00"))).toBe("06:05");
});

type Call = { url: string; init: RequestInit };
const calls: Call[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls.length = 0;
  resetSession();
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/api/session") return Response.json({ token: "tok" });
    return Response.json({ etag: "e2", policy: {}, changes: [], sessions: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

test("startSleep sends PUT with confirm and If-Match; wakeUp sends DELETE", async () => {
  await startSleep({ until: "07:00", maxContinues: 5 }, "E1");
  await wakeUp("E2");
  const [put, del] = calls.filter((c) => c.url !== "/api/session");
  const hdr = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];
  expect([put!.init.method, put!.url, hdr(put!, "If-Match")]).toEqual(["PUT", "/api/policy/sleep", "E1"]);
  expect(JSON.parse(put!.init.body as string)).toEqual({ until: "07:00", maxContinues: 5, confirm: true });
  expect([del!.init.method, del!.url, hdr(del!, "If-Match"), del!.init.body]).toEqual(["DELETE", "/api/policy/sleep", "E2", undefined]);
});

test("the start confirm dialog carries the main-rule and indirect-execution notes", () => {
  const html = renderToStaticMarkup(createElement(PolicySleep, { policy: policy(), writable: true, reportOpen: false, onDone: () => {}, onFailure: () => {} }));
  expect(html).toContain("Sleep never loosens a main-session rule you set yourself (your deny/ask overrides stay).");
  // renderToStaticMarkup escapes the apostrophe in "night's".
  expect(html).toContain("The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night&#x27;s commits when you wake.");
  expect(html).toContain("Up to 10 extra turns per manager session");
});

test("fetchSleepReport builds the query only from given params", async () => {
  await fetchSleepReport();
  await fetchSleepReport("2026-11-28T00:00:00.000Z", "sess-1");
  expect(calls.map((c) => c.url)).toEqual([
    "/api/policy/sleep/report",
    "/api/policy/sleep/report?since=2026-11-28T00%3A00%3A00.000Z&session=sess-1",
  ]);
});
