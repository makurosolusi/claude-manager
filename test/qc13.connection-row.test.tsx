import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionRow, type RowDrag } from "../src/web/components/claude.connections.row.tsx";

// QC13 (T-637): a saved connection name of up to 60 unbroken characters (the form's maxLength) ran past the row and
// the card at 390 px, pushing the page to 493 px wide (screenshot overflow-long-name-390-dark.png).
const LONG_NAME = "SuperLongConnectionNameWithoutAnySpacesABCDEFGHIJKLMNOPQ";
const noop = () => {};
const drag: RowDrag = { dragging: null, over: null, onStart: noop, onOver: noop, onDrop: noop, onEnd: noop };

const rowHtml = () => {
  const e = {
    id: "long", name: LONG_NAME, kind: "token", baseUrl: "https://api.example.test/v1", fingerprint: "…0000·1a2b3c4d", tokenSetAt: "2026-12-01T00:00:00Z",
    expiresOn: null, api: "openai", models: null, expiresInDays: null, connected: null, lastOk: null, lastError: null, expiredAt: null,
    health: { status: "ok", until: null, reason: null }, usedBy: { host: false, managers: [], workers: [] }, quota: "unknown", duplicateOf: null,
  } as unknown as Parameters<typeof ConnectionRow>[0]["e"];
  return renderToStaticMarkup(createElement(ConnectionRow, {
    e, usedByKnown: true, index: 0, count: 1, active: false, manual: false, preferred: false, canWrite: true, busy: false,
    drag, testNote: null, onMove: noop, onPrefer: noop, onEdit: noop, onRemove: noop, onTest: noop, onSwitch: noop, onPause: noop, lastActive: false,
  }));
};

describe("qc13 connection row", () => {
  test("a long unbroken connection name wraps inside the row instead of overflowing the card", () => {
    const html = rowHtml();
    const m = html.match(new RegExp(`<span class="([^"]*)">${LONG_NAME}</span>`));
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/break-words|break-all|overflow-wrap|wrap-anywhere|min-w-0/);
    expect(m![1]).toMatch(/break-words|break-all|overflow-wrap|wrap-anywhere/);
  });
});
