import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { HostCallError } from "../src/host/host.client.ts";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import { showArgs, showVerbs, SHOW_INTERVAL_MS } from "../src/host/host.show.ts";
import { HOST_VERBS, type HostCall, type HostEvent } from "../src/host/host.types.ts";
import { showTool } from "../src/mcp/mcp.show.ts";
import { runShow } from "../src/commands/show.command.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { ShowOfferToast } from "../src/web/components/show.toast.tsx";
import { goTo, offerOf, showHref, type ShowOffer } from "../src/web/lib/show.client.ts";

// test-only values
const MGR = "mgr-show-0001";
const OFFER: ShowOffer = { type: "show", id: "s-1", path: "/settings/notifications", focus: "sounds", label: "Notification sounds", by: "Otter", at: 1 };

function host(tabs = 1) {
  let t = 0;
  const sent: HostEvent[] = [];
  const v = showVerbs({ emit: (e) => sent.push(e), tabs: () => tabs, nameOf: (id) => (id === MGR ? "Otter" : undefined), now: () => t });
  return { call: v["ui.show"], sent, tick: (ms: number) => void (t += ms) };
}

describe("ui.show on the host", () => {
  test("is a registered host verb", () => expect(HOST_VERBS).toContain("ui.show"));

  test("accepts only a dashboard route and an element id; never an external URL", () => {
    expect(showArgs({ path: "/settings/notifications", focus: "sounds", label: " Sounds " })).toEqual({ path: "/settings/notifications", focus: "sounds", label: "Sounds" });
    for (const path of ["https://evil.example", "//evil.example/x", "settings", "/Settings", "/a?x=1", "/a#b", "javascript:alert(1)", ""]) expect(() => showArgs({ path, label: "x" })).toThrow("path must be");
    expect(() => showArgs({ path: "/x", focus: "a b", label: "x" })).toThrow("focus must be");
    expect(() => showArgs({ path: "/x", label: "" })).toThrow("label must be");
    expect(() => showArgs({ path: "/x", label: "x".repeat(121) })).toThrow("label must be");
  });

  test("masks a secret in the label", () => {
    expect(showArgs({ path: "/x", label: "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }).label).not.toContain("sk-ant-api03-abcdefghij");
  });

  test("broadcasts one show event with the manager's name; delivered counts the open dashboards", () => {
    const h = host();
    expect(h.call({ path: "/settings", focus: "voice", label: "Voice", managerId: MGR })).toEqual({ delivered: 1 });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ type: "show", path: "/settings", focus: "voice", label: "Voice", by: "Otter", at: 0 });
  });

  test("no dashboard tab open: delivered 0 and nothing is sent", () => {
    const h = host(0);
    expect(h.call({ path: "/settings", label: "Voice", managerId: MGR })).toEqual({ delivered: 0 });
    expect(h.sent).toEqual([]);
  });

  test("one offer per 5 s per manager; another manager is not held back", () => {
    const h = host();
    h.call({ path: "/a", label: "A", managerId: MGR });
    expect(() => h.call({ path: "/b", label: "B", managerId: MGR })).toThrow("try again in 5 s");
    expect(h.call({ path: "/b", label: "B", managerId: "mgr-other" })).toEqual({ delivered: 1 });
    h.tick(SHOW_INTERVAL_MS);
    expect(h.call({ path: "/b", label: "B", managerId: MGR })).toEqual({ delivered: 1 });
  });

  test("show is an all-subscriber event: it reaches the host-wide feed", () => {
    const subs = new Subscribers();
    const got: HostEvent[] = [];
    subs.add(GLOBAL_FEED, (e) => got.push(e));
    subs.emit(OFFER);
    expect(got.map((e) => e.type)).toEqual(["show"]);
  });
});

function fakeWs() {
  const sent: string[] = [];
  const ws = { data: { deviceId: null, hello: true, subs: new Set(), helloTimer: null }, readyState: 1, send: (s: string) => sent.push(s), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as Ws, sent };
}

describe("delivery to owner tabs", () => {
  test("every owner tab gets the offer once, even when several feeds carry it; a non-owner socket gets none", () => {
    let push: (e: HostEvent) => void = () => {};
    const [owner, other] = [fakeWs(), fakeWs()];
    const feeds = createFeeds({ subscribe: ((_: string, onEvent: (e: HostEvent) => void) => ((push = onEvent), () => {})) as never, voiceTo: () => [owner.ws] });
    feeds.watchVoice(owner.ws);
    feeds.join(MGR, other.ws);
    push(OFFER);
    push(OFFER);
    expect(owner.sent.map((s) => JSON.parse(s))).toEqual([OFFER]);
    expect(other.sent).toEqual([]);
    feeds.stop();
  });
});

describe("show_owner tool and show command", () => {
  const calls: HostCall[] = [];
  const call = (delivered: number) => async (req: HostCall) => (calls.push(req), { delivered });

  test("the tool sends ui.show as this manager and says when no tab is open", async () => {
    const tool = showTool({ managerId: MGR, call: call(1) });
    const r = await tool.handler({ page: "/settings", focus: "voice", label: "Voice" });
    expect(calls.at(-1)).toEqual({ verb: "ui.show", args: { path: "/settings", label: "Voice", managerId: MGR, focus: "voice" } });
    expect(r.isError).toBeFalsy();
    const none = await showTool({ managerId: MGR, call: call(0) }).handler({ page: "/settings", label: "Voice" });
    expect(none.content[0]!.text).toContain("open_link");
    expect((await tool.handler({ page: "/settings" })).isError).toBe(true);
  });

  test("the tool reports the host's refusal", async () => {
    const tool = showTool({ managerId: MGR, call: async () => { throw new HostCallError("ui.show: one offer per 5 s; try again in 3 s", 409); } });
    const r = await tool.handler({ page: "/settings", label: "Voice" });
    expect([r.isError, r.content[0]!.text]).toEqual([true, "Not shown: ui.show: one offer per 5 s; try again in 3 s"]);
  });

  test("the command passes path, focus, label and the session; exit 1 with no tab", async () => {
    const out: string[] = [];
    const env = { CLAUDE_MANAGER_HOST_SESSION: MGR };
    expect(await runShow(["/settings/notifications", "--focus", "sounds", "--label", "Sounds"], { call: call(1), env, out: (t) => out.push(t) })).toBe(0);
    expect(calls.at(-1)).toEqual({ verb: "ui.show", args: { path: "/settings/notifications", label: "Sounds", focus: "sounds", managerId: MGR } });
    expect(await runShow(["/settings", "--label", "Settings"], { call: call(0), env: {}, out: (t) => out.push(t) })).toBe(1);
    expect(out.at(-1)).toContain("open <page> --print");
    await expect(runShow(["/settings"], { call: call(1), env })).rejects.toThrow("--label are required");
  });
});

describe("the dashboard side", () => {
  test("a frame with a bad path or focus is ignored", () => {
    expect(offerOf(OFFER)).toEqual(OFFER);
    expect(offerOf({ ...OFFER, path: "https://evil.example" })).toBeNull();
    expect(offerOf({ ...OFFER, path: "//evil.example" })).toBeNull();
    expect(offerOf({ ...OFFER, focus: "<img>" })).toBeNull();
    expect(offerOf({ type: "voice" })).toBeNull();
  });

  test("Show me goes to #<path>?focus=<focus> and spotlights the focus", () => {
    expect(showHref(OFFER)).toBe("#/settings/notifications?focus=sounds");
    expect(showHref({ path: "/settings" })).toBe("#/settings");
    const went: string[] = [];
    goTo(OFFER, { navigate: (h) => went.push(h), spot: async (id) => (went.push(`spot:${id}`), true) });
    expect(went).toEqual(["#/settings/notifications?focus=sounds", "spot:sounds"]);
  });

  test("the toast names the manager and the label, with Show me; only the cross dismisses", () => {
    const html = renderToStaticMarkup(createElement(ShowOfferToast, { offer: OFFER, onClose: () => {} }));
    expect(html).toContain("Otter wants to show you: <strong>Notification sounds</strong>");
    expect(html).toContain(">Show me</button>");
    expect(html).not.toContain(">Dismiss</button>");
    expect(html.match(/<button/g)).toHaveLength(2); // Show me and the cross
    expect(html).toContain('aria-label="Dismiss notice"');
  });
});
