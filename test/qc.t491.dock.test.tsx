import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContactRows } from "../src/web/components/workspace.dock.contacts.tsx";
import { SessionBody } from "../src/web/components/workspace.dock.cards.tsx";

// T-491 visual QC (real browser, 280 px dock and 390 px drawer, worst-case text). Each test pins one bug and FAILS ON PURPOSE until fixed.

const longName = "Office Mac with an extremely long device name that goes on and on and on";
const contact = (over: Record<string, unknown> = {}) => ({
  deviceId: "d1", tag: "A1B2", name: longName, trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
  perms: { directory: true, call: true, projects: null }, projects: [], ...over,
});
const rows = (c: unknown[]) => renderToStaticMarkup(createElement(ContactRows, { contacts: c as never, busy: false, openId: null, onOpen: () => {}, onAct: () => {} }));

describe("T-491 QC", () => {
  // Repro: 280 px dock (or 390 px drawer), a contact with a long name, trust Friend, "Stop messages" granted.
  // Observed: the name button measured 5 px wide ("C" / "Pending ..."): min-w-0 flex-1 truncate, with no floor, beside the badge and the 127 px button.
  // Expected: the name keeps a readable width (a floor, or the row wraps the buttons below the name).
  test("a long contact name keeps a width floor next to the badge and the Stop messages button", () => {
    const out = rows([contact()]);
    const btn = out.match(/<button[^>]*aria-expanded[^>]*>/)?.[0] ?? "";
    expect(btn).not.toBe("");
    expect(btn).toMatch(/min-w-(?!0\b)[\w[\]./]+|basis-/);
  });

  // Repro: 390 px, Overview drawer, Team widget with the team view open: the team name link ("Default") measured 49x17 px.
  // Expected: 44 px target under sm (docs/ux.md section 6), like LINK in agents.team.header.tsx.
  test("the team name link in the Team widget has a 44 px target under sm", async () => {
    const src = await Bun.file(new URL("../src/web/components/workspace.team.tsx", import.meta.url)).text();
    const tag = src.match(/<a href=\{divisionHref\(team\.id\)\}[^>]*>/)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag).toMatch(/max-sm:min-h-11/);
  });

  // Repro: This chat widget, model "claude-opus-4-7-20260101". Observed "opus-4-7" (a raw id). Plan section 1: "Model: Opus 4.7".
  test("This chat shows the model as a name, not an id", () => {
    const out = renderToStaticMarkup(createElement(SessionBody, { session: { model: "claude-opus-4-7-20260101", usedPct: 62, costUsd: 0.42 } as never }));
    expect(out).toContain("Opus 4.7");
    expect(out).not.toContain("opus-4-7");
  });
});
