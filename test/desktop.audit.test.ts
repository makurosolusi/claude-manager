import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditDesktop } from "../src/desktop/desktop.audit.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";

let home: string;
const before = process.env.CLAUDE_MANAGER_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cm-desk-audit-"));
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  if (before === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const rows = () => readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("one line per action in the policy audit; typed text only as its length", () => {
  expect(auditDesktop({ verb: "type", decision: "allow", agent: { id: "a-1", name: "Ana" }, app: "Mail", typed: 12 })).toBeNull();
  expect(auditDesktop({ verb: "click", decision: "ask", agent: null, app: "Mail", note: "send" })).toBeNull();
  expect(auditDesktop({ verb: "app", decision: "allow", agent: null, app: "Notes" })).toBeNull();
  expect(auditDesktop({ verb: "click", decision: "allow", agent: null, app: "Dock", place: "dock" })).toBeNull();
  expect(auditDesktop({ verb: "click", decision: "ask", agent: null, app: "Mail", note: "publish", leads: "post", by: "look" })).toBeNull();
  expect(auditDesktop({ verb: "click", decision: "allow", agent: null, app: "Mail", leads: "send", by: "owner" })).toBeNull();
  expect(auditDesktop({ verb: "clear", decision: "allow", agent: null, app: "Notification Center", by: "owner", closed: 13 })).toBeNull();
  expect(rows()[6].detail.command).toBe("clear ordered in the owner's own words closed 13 notifications");
  expect(rows()[5].detail.command).toBe("click ordered in the owner's own words");
  expect(rows()[4].detail.command).toBe("click publish leads post by look");
  expect(rows()[3].detail.command).toBe("click in dock");
  expect(rows()[2]).toMatchObject({ decision: "allow", rule: "desktop:app", detail: { target: "Notes", command: "app" } });
  expect(rows()[0]).toMatchObject({ role: "desktop", cap: "desktop", decision: "allow", rule: "desktop:type", session_id: "a-1", detail: { agent: "Ana", target: "Mail", command: "type typed 12 characters" } });
  expect(rows()[1]).toMatchObject({ decision: "ask", session_id: null, detail: { target: "Mail", command: "click send" } });
});

test("a manager's answer says that it was not the owner's", () => {
  for (const by of [{ byManager: true as const }, {}]) auditDesktop({ verb: "answer", decision: "allow", agent: { id: "a-1", name: "Ana" }, app: "Terminal", note: "protected-app", ...by });
  expect(rows().map((r) => r.detail.command)).toEqual(["answer protected-app by a manager, not the owner", "answer protected-app"]);
});

test("a failed write is an error text, not a throw", () => {
  process.env.CLAUDE_MANAGER_HOME = "/dev/null/nope";
  expect(auditDesktop({ verb: "see", decision: "deny", agent: null })).toContain("audit append failed");
});
