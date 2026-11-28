import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthorityBody, AUTHORITY_HEADER, BYPASS_NOTE, POLICY_OFF_NOTE } from "../src/web/components/policy.authority.tsx";
import { GrantsTable } from "../src/web/components/policy.authority.grants.tsx";
import { ScopeEditor } from "../src/web/components/policy.authority.scope.tsx";
import { type AuthorityGrant, type AuthorityResponse, managerNames, timeLeft, todayLine, toggleCap } from "../src/web/lib/authority.client.ts";

const NOW = Date.parse("2026-11-28T12:00:00.000Z"); // test-only
const grant: AuthorityGrant = { id: "g1", managerId: "11111111-1111-4111-8111-111111111111", project: "alpha", agentType: "coder", caps: ["shell", "git"], until: "2999-01-01T00:00:00.000Z", reason: "run the build", by: "manager", at: "2026-11-28T11:00:00.000Z" };
const delegation = { enabled: true, caps: ["read", "shell"] as AuthorityResponse["delegation"]["caps"], maxTtlMin: 720 };
const noop = () => {};
const M2 = "22222222-2222-4222-8222-222222222222"; // test-only
const managers = [{ id: grant.managerId, project: "alpha" }, { id: M2, project: "beta" }];
const data: AuthorityResponse = { delegation, policyEnabled: true, grants: [grant], managers, hostDown: false, today: { granted: 3, used: 12 }, etag: "e" };
const body = (over: Partial<AuthorityResponse> = {}, readOnly = false) =>
  renderToStaticMarkup(AuthorityBody({ data: { ...data, ...over }, readOnly, busy: false, onSave: noop, onRevoke: noop, onRevokeAll: noop })).replaceAll("&#x27;", "'");

test("scope editor: a checkbox per capability, checked from the scope, high risk on the caps riskOf rates high (shell, web, mcp)", () => {
  const html = renderToStaticMarkup(ScopeEditor({ delegation, readOnly: false, busy: false, names: {}, onSave: noop }));
  for (const cap of ["read", "edit", "test", "shell", "web", "mcp", "git", "agents"]) expect(html).toContain(`<span class="font-mono">${cap}</span>`);
  expect(html.match(/type="checkbox"/g)).toHaveLength(8);
  expect(html.match(/checked=""/g)).toHaveLength(2);
  expect(html.match(/high risk/g)).toHaveLength(3);
  expect(html).toMatch(/shell<\/span><span[^>]*>high risk/);
  expect(html).toContain('value="720"');
});

test("scope editor lists per-manager overrides with a Remove button", () => {
  const html = renderToStaticMarkup(ScopeEditor({ delegation: { ...delegation, managers: { m1: ["read"] } }, readOnly: false, busy: false, names: { m1: "alpha" }, onSave: noop }));
  expect(html).toContain("alpha");
  expect(html).toContain("Remove");
});

test("the card shows the header, bypass note, today line and the grants table with Revoke", () => {
  const html = body();
  expect(html).toContain(AUTHORITY_HEADER);
  expect(html).toContain(BYPASS_NOTE);
  expect(html).toContain("Managers granted 3 times · 12 uses today");
  expect(html).toContain("alpha");
  expect(html).toContain("shell, git");
  expect(html).toMatch(/\d+h \d+m/);
  expect(html).toContain("run the build");
  expect(html).toContain("Revoke");
  expect(html).toContain("Revoke all");
  expect(html).not.toContain(POLICY_OFF_NOTE);
});

test("the override list offers every known manager, not only those with grants; a shared project shows the id prefix", () => {
  const html = body();
  expect(html).toContain("Add an override");
  expect(html).toContain(`<option value="${M2}">beta</option>`);
  const twin = { id: "33333333-3333-4333-8333-333333333333", project: "alpha" };
  expect(managerNames({ managers: [...managers, twin], grants: [] })).toEqual({ [grant.managerId]: "alpha · 11111111", [M2]: "beta", [twin.id]: "alpha · 33333333" });
  expect(managerNames({ managers: [], grants: [grant] })).toEqual({ [grant.managerId]: "alpha" }); // a grant of a manager the list missed
});

test("policy off says so; host down says grants can't be listed", () => {
  expect(body({ policyEnabled: false })).toContain(POLICY_OFF_NOTE);
  expect(body({ hostDown: true, grants: [] })).toContain("can't be listed");
});

test("read-only: no buttons, no enabled checkboxes", () => {
  const html = body({}, true);
  expect(html).not.toContain("<button");
  expect(html).not.toContain("Revoke");
  expect(html.match(/disabled=""/g)!.length).toBeGreaterThanOrEqual(9);
  expect(renderToStaticMarkup(GrantsTable({ grants: [grant], readOnly: true, busy: false, now: NOW, onRevoke: noop, onRevokeAll: noop }))).toContain("alpha");
});

test("helpers: time left, today line, cap toggle keeps order", () => {
  expect(timeLeft("2026-11-28T12:45:00.000Z", NOW)).toBe("45m");
  expect(timeLeft("2026-11-28T11:00:00.000Z", NOW)).toBe("expired");
  expect(todayLine({ granted: 1, used: 1 })).toBe("Managers granted 1 time · 1 use today");
  expect(toggleCap(["shell"], "read", true)).toEqual(["read", "shell"]);
  expect(toggleCap(["read", "shell"], "read", false)).toEqual(["shell"]);
});
