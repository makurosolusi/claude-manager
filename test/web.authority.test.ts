import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { Overlay } from "../src/policy/policy.overlays.ts";
import { AuthorityBody, AUTHORITY_HEADER, AUTHORITY_TITLE, POLICY_OFF_NOTE, SavedNotice, undoPatch } from "../src/web/components/policy.authority.tsx";
import { NO_TEMPORARY } from "../src/web/components/policy.authority.overlays.tsx";
import { GRANT_MINUTES, grantLabel, ScopeEditor } from "../src/web/components/policy.authority.scope.tsx";
import { type AuthorityResponse, byLabel, clock, timeLeft, todayLine, toggleCap } from "../src/web/lib/authority.client.ts";

const NOW = Date.parse("2026-11-28T12:00:00.000Z"); // test-only
const overlay: Overlay = { id: "o1", row: "coder", cap: "shell", until: "2999-01-01T00:00:00.000Z", by: "manager:11111111-aaaa", reason: "run the build" };
const delegation = { caps: ["read", "shell"] as AuthorityResponse["delegation"]["caps"], maxTtlMin: 720 };
const noop = () => {};
const data: AuthorityResponse = { delegation, policyEnabled: true, overlays: [overlay], today: { granted: 3, used: 12 }, etag: "e" };
const body = (over: Partial<AuthorityResponse> = {}, readOnly = false) =>
  renderToStaticMarkup(AuthorityBody({ data: { ...data, ...over }, readOnly, busy: false, onSave: noop, onRevoke: noop, onRevokeAll: noop })).replaceAll("&#x27;", "'");
const scope = (maxTtlMin = 720) => renderToStaticMarkup(createElement(ScopeEditor, { delegation: { ...delegation, maxTtlMin }, readOnly: false, busy: false, onSave: noop }));

test("title and subtitle are the plain ones", () => {
  expect(AUTHORITY_TITLE).toBe("What managers may grant");
  expect(AUTHORITY_HEADER).toBe("Managers can give their helpers these permissions for a while, without asking you.");
});

test("checkboxes: all 12 in plain words, checked from the scope; push, secrets, settings and delete keep a High risk badge", () => {
  const html = scope();
  expect(html.match(/type="checkbox"/g)).toHaveLength(12);
  expect(html.match(/checked=""/g)).toHaveLength(2);
  expect(html.match(/High risk/g)).toHaveLength(8); // badge text + its title, four times
  for (const name of ["Read files", "Run shell commands", "Push and publish", "Change this protection", "Delete folders"]) expect(html).toContain(`<span>${name}</span>`);
  expect(html).not.toMatch(/font-mono">(push|control)</);
});

test("grant length: a select under a closed Advanced, 1 h to 24 h, stored as minutes", () => {
  const html = scope();
  expect(html).toMatch(/<details[^>]*><summary[^>]*>Advanced<\/summary>/);
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(html).toContain("Grants last up to");
  expect(GRANT_MINUTES).toEqual([60, 240, 720, 1440]);
  expect(GRANT_MINUTES.map(grantLabel)).toEqual(["1 h", "4 h", "12 h", "24 h"]);
  expect(html).toContain('<option value="720" selected="">12 h</option>');
  expect(html).not.toContain('type="number"');
  expect(scope(90)).toContain('<option value="90" selected="">90 min</option>'); // a length set from the CLI stays as is
});

test("temporary permissions: who, what, until and Revoke; the grant count lives in a tooltip on the title", () => {
  const html = body();
  expect(html).toContain("Temporary permissions");
  expect(html).not.toContain("Active overlays");
  expect(html).toMatch(/Manager 11111111 let <strong>coder<\/strong> run shell commands until <time dateTime="2999-01-01T00:00:00.000Z"/);
  expect(html).toContain("run the build");
  expect(html).toContain(">Revoke</button>");
  expect(html).toMatch(/role="tooltip"[^>]*>Managers granted 3 times · 12 uses today</);
  expect(html).not.toContain(POLICY_OFF_NOTE);
  expect(body({ policyEnabled: false })).toContain(POLICY_OFF_NOTE);
  expect(body({ overlays: [] })).toContain(NO_TEMPORARY);
  expect(NO_TEMPORARY).toBe("No temporary permissions right now.");
  expect(body({ overlays: [overlay, { ...overlay, id: "o2" }] })).toContain("Revoke all");
});

test("read-only: no buttons", () => {
  const html = body({}, true);
  expect(html).not.toContain("<button");
  expect(html).toContain("coder");
});

test("helpers: time left, by label, today line, cap toggle keeps order", () => {
  expect(timeLeft("2026-11-28T12:45:00.000Z", NOW)).toBe("45m");
  expect(timeLeft("2026-11-28T11:00:00.000Z", NOW)).toBe("expired");
  expect(timeLeft("2026-12-01T16:00:00.000Z", NOW)).toBe("3d 4h");
  expect(clock("2026-11-28T13:00:00.000Z", NOW)).not.toMatch(/[A-Za-z]/); // today: time only
  expect(clock("2026-12-01T16:00:00.000Z", NOW)).toMatch(/Dec/); // more than a day away: with the date
  expect([byLabel("owner"), byLabel("sleep")]).toEqual(["You", "Sleep mode"]);
  expect(todayLine({ granted: 1, used: 1 })).toBe("Managers granted 1 time · 1 use today");
  expect(toggleCap(["shell"], "read", true)).toEqual(["read", "shell"]);
});

test("temporary permissions in Indonesian: the helpers and the list follow the language", () => {
  try {
    setCurrentLang("id");
    expect([byLabel("owner"), byLabel("sleep")]).toEqual(["Anda", "Mode tidur"]);
    expect(timeLeft("2026-11-28T11:00:00.000Z", NOW)).toBe("sudah berakhir");
    expect(timeLeft("2026-12-01T16:00:00.000Z", NOW)).toBe("3 hari 4 jam");
    expect(todayLine({ granted: 1, used: 2 })).toBe("Hari ini manager memberi izin 1 kali · dipakai 2 kali");
    const html = body({ overlays: [overlay, { ...overlay, id: "o2", until: "2000-01-01T00:00:00.000Z" }] });
    expect(html).toMatch(/Manager 11111111 mengizinkan <strong>coder<\/strong> menjalankan perintah shell sampai <time/);
    expect(html).toContain("(sisa ");
    expect(html).toContain("(sudah berakhir)");
    expect(html).toContain(">Cabut semua</button>");
  } finally {
    setCurrentLang("en");
  }
});

test("undoPatch puts back the exact previous caps and grant length, as a copy", () => {
  const prev = { caps: ["read", "shell"] as AuthorityResponse["delegation"]["caps"], maxTtlMin: 240 };
  const patch = undoPatch(prev);
  expect(patch).toEqual({ caps: ["read", "shell"], maxTtlMin: 240 });
  expect(patch.caps).not.toBe(prev.caps);
});

test("saved notice: Saved with an Undo button; after Undo it only says it is back", () => {
  const html = (undone: boolean) => renderToStaticMarkup(createElement(SavedNotice, { undone, busy: false, onUndo: noop, onClose: noop }));
  expect(html(false)).toMatch(/Saved[\s\S]*>Undo<\/button>/);
  expect(html(true)).toContain("Undone · what managers may grant is back as it was");
  expect(html(true)).not.toContain(">Undo<");
});
