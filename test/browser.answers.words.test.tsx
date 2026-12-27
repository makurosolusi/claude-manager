import { afterAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LedgerRow } from "../src/browser/browser.ledger.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { GatePromptView } from "../src/web/components/browser.hands.tsx";
import { PermissionPromptView } from "../src/web/components/browser.permission.tsx";
import { collapseRows } from "../src/web/components/browser.steps.tsx";
import { WorkspaceBrowserAgent } from "../src/web/components/workspace.browser.agent.tsx";
import { browserStepSentence, isFailure, stepLabel } from "../src/web/lib/browser.labels.ts";
import { resetManagerRows, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import { session } from "./web.browser.view.test.ts";

afterAll(() => setCurrentLang("en"));

const row = (over: Partial<LedgerRow>): LedgerRow =>
  ({ ts: 1, session: "b-aaaa-1", agent: "coder", profile: "admin", target: "www.kompas.com", verb: "click", decision: "allow", result: "ok", ...over });
const gate = (answer: "yes" | "no") => row({ verb: "gate", reason: `${answer}:click`, decision: answer === "yes" ? "allow" : "deny", result: answer === "yes" ? "ok" : "denied" });
const perm = (reason: string, over: Partial<LedgerRow> = {}) => row({ verb: "permission", reason, decision: "deny", result: "denied", ...over });
const inBoth = (r: LedgerRow) => (["en", "id"] as const).map((l) => (setCurrentLang(l), stepLabel(r)));

describe("answers in the lists", () => {
  test("his Yes and his No read as his answer, with no refusal behind it and not as a failure", () => {
    expect(inBoth(gate("yes"))).toEqual(["You answered Yes", "Anda menjawab Ya"]);
    expect(inBoth(gate("no"))).toEqual(["You answered No", "Anda menjawab Tidak"]);
    expect(isFailure(gate("no"))).toBe(false);
    expect(isFailure(row({ result: "denied", reason: "owner-no" }))).toBe(false);
    expect(isFailure(row({ result: "denied", reason: "block:x" }))).toBe(true);
  });

  test("one question and one answer: the held click, the answer, and the click only after a Yes", () => {
    setCurrentLang("id");
    const held = row({ reason: "held", result: "denied", decision: "deny", arg: "#act" });
    const lines = (rows: LedgerRow[]) => collapseRows(rows.map((r, i) => ({ ...r, n: i }))).map((g) => stepLabel(g.row));
    expect(lines([held, gate("no"), row({ reason: "owner-no", result: "denied", arg: "#act" })])).toEqual([stepLabel(held), "Anda menjawab Tidak"]);
    expect(lines([held, gate("yes"), row({ arg: "#act" })])).toHaveLength(3);
    expect(lines([gate("yes"), gate("no")])).toEqual(["Anda menjawab Ya", "Anda menjawab Tidak"]);
    expect(collapseRows([{ ...gate("no"), n: 0 }])[0]!.row.result).toBe("ok");
  });

  test("a refused site question names the site and what was asked", () => {
    expect(inBoth(perm("block:by-app:notifications"))).toEqual(["Blocked notifications from www.kompas.com", "Memblokir notifikasi dari www.kompas.com"]);
    expect(inBoth(perm("block:by-app:camera.microphone"))).toEqual(["Blocked camera and microphone from www.kompas.com", "Memblokir kamera dan mikrofon dari www.kompas.com"]);
    expect(inBoth(perm("block:by-app:midi"))).toEqual(["Blocked a request from www.kompas.com", "Memblokir permintaan dari www.kompas.com"]);
    expect(inBoth(perm("block:by-app:camera", { target: "" }))).toEqual(["Blocked camera", "Memblokir kamera"]);
    expect(inBoth(perm(""))).toEqual(["Blocked a request from www.kompas.com", "Memblokir permintaan dari www.kompas.com"]);
    expect(isFailure(perm("block:by-app:camera"))).toBe(false);
  });

  test("his own answers and site settings have words too", () => {
    setCurrentLang("en");
    expect(stepLabel(perm("block:camera"))).toBe("You blocked camera from www.kompas.com");
    expect(stepLabel(perm("allow:camera"))).toBe("You allowed camera for www.kompas.com");
    expect(stepLabel(perm("once:geolocation"))).toBe("You allowed location once for www.kompas.com");
    expect(stepLabel(perm("forget:camera"))).toBe("You cleared the saved answer about camera for www.kompas.com");
  });

  test("the Activity line has the same words and no audit code; an unknown verb keeps the old words", () => {
    setCurrentLang("id");
    const line = (verb: string, note: string) => browserStepSentence({ rule: `browser:${verb}`, decision: "deny", detail: { command: `${verb} admin b-aaaa-1 ${note} denied`, target: "www.kompas.com" } } as never);
    expect(line("permission", "block:by-app:notifications")).toBe("Memblokir notifikasi dari www.kompas.com");
    expect(line("gate", "no:click")).toBe("Anda menjawab Tidak di www.kompas.com");
    expect(stepLabel(row({ verb: "newthing" }))).toContain("newthing");
  });
});

describe("who asks", () => {
  const held = { key: "", verb: "click", name: "Hapus akun", at: 7, answer: null };
  const ask = { id: "p1", origin: "https://example.com", wants: ["camera" as const], at: 1, computer: "mac" };
  const noop = () => {};

  test("both question boxes say the asker's name first, and nothing without one", () => {
    const boxes = (asker?: string) => [
      renderToStaticMarkup(createElement(GatePromptView, { asker, name: "Hapus akun", at: 7, busy: false, note: null, onAnswer: noop })),
      renderToStaticMarkup(createElement(PermissionPromptView, { asker, ask, busy: false, error: null, onAnswer: noop })),
    ];
    for (const out of boxes("Felix")) expect(out).toMatch(/>Felix<\/p><p class="font-medium/);
    for (const out of boxes(undefined)) expect(out).not.toContain("text-xs text-muted-foreground\">Felix");
  });

  test("the panel beside the chat uses the chat's current call name, not for his own browser", async () => {
    resetManagerRows();
    const socket = { on: () => noop } as never;
    const off = subscribeManagerRows(socket, noop, { fetchRows: async () => [{ id: "ab12cd34", callName: "Felix", cwd: "/w/shop", status: "idle" }] as never, doc: { hidden: true, addEventListener: noop, removeEventListener: noop } as never });
    try {
      await Bun.sleep(1);
      const html = (over: Partial<BrowserSession>) => {
        const viewed = session({ gate: held, ...over });
        const wb = { ready: true, failed: null, feed: null, viewed, list: [viewed], follow: true, setFollow: noop, pick: noop, end: noop, error: null, connected: false } as never;
        return renderToStaticMarkup(createElement(WorkspaceBrowserAgent, { wb, chatId: null, visible: true, max: false, onMax: noop, canMax: false, onToast: noop }));
      };
      expect(html({})).toContain(">Felix</p>");
      expect(html({ startedBy: "owner" })).not.toContain(">Felix</p>");
    } finally {
      off();
      resetManagerRows();
    }
  });
});
