import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConnEntryView } from "../src/claude/connections.types.ts";
import { ConnectionRow, type RowDrag } from "../src/web/components/claude.connections.row.tsx";
import { sameAccountNote } from "../src/web/lib/claude.connection.ts";

// test-only fixtures
const entry = (id: string, name: string, fingerprint: string | null): ConnEntryView => ({
  id, name, kind: "token", baseUrl: "https://proxy.example.test/v1", fingerprint, tokenSetAt: "2026-12-01T00:00:00Z", expiresOn: null, api: "anthropic", models: null, expiresInDays: null, connected: null, lastOk: null,
  lastError: null, expiredAt: null, health: { status: "ok", until: null, reason: null }, usedBy: { host: false, managers: [], workers: [] }, quota: "unknown", duplicateOf: null,
});
const noop = () => {};
const drag: RowDrag = { dragging: null, over: null, onStart: noop, onOver: noop, onDrop: noop, onEnd: noop };
const row = (e: ConnEntryView, sameNote: string | null) => renderToStaticMarkup(createElement(ConnectionRow, {
  e, usedByKnown: true, index: 0, count: 2, active: false, manual: false, preferred: false, canWrite: true, busy: false, drag, testNote: null, sameNote,
  onMove: noop, onPrefer: noop, onEdit: noop, onRemove: noop, onTest: noop, onSwitch: noop, onPause: noop, lastActive: false,
}));

describe("same account note", () => {
  const same = [entry("a", "Work", "…1111·aaaa"), entry("b", "Spare", "…1111·aaaa"), entry("c", "Other", "…2222·bbbb")];

  test("the first entry of a shared fingerprint names the others; the rest and unrelated entries get none", () => {
    expect(sameAccountNote(same, "a")).toBe("Same account as Spare: not a backup.");
    expect(sameAccountNote(same, "b")).toBeNull();
    expect(sameAccountNote(same, "c")).toBeNull();
  });

  test("different fingerprints and entries without one (a login) give no note", () => {
    expect(sameAccountNote([entry("a", "A", "…1111·aaaa"), entry("b", "B", "…2222·bbbb")], "a")).toBeNull();
    expect(sameAccountNote([entry("a", "A", null), entry("b", "B", null)], "a")).toBeNull();
  });

  test("the row renders the note once as an inline note, and nothing without it", () => {
    const html = row(same[0]!, sameAccountNote(same, "a"));
    expect(html.match(/Same account as Spare: not a backup\./g)).toHaveLength(1);
    expect(html).toContain('role="note"');
    expect(row(same[2]!, sameAccountNote(same, "c"))).not.toContain("Same account");
  });
});
