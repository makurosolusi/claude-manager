import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditBrowser, BROWSER_CAP, hostPath } from "../src/browser/browser.audit.ts";
import { DETAIL_KEYS } from "../src/policy/audit.detail.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";

let home: string;
let saved: string | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "baud-"));
  saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

const lines = () => readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("hostPath", () => {
  test("keeps host and path, drops scheme, query, fragment and credentials", () => {
    expect(hostPath("https://user:pw@example.com:8080/a/b?token=SECRET#frag")).toBe("example.com:8080/a/b");
    expect(hostPath("http://127.0.0.1:3000/")).toBe("127.0.0.1:3000");
    expect(hostPath("not a url?x=1")).toBe("not a url");
  });

  test("a second run changes nothing, and only http(s) is read as an address", () => {
    for (const [input, out] of [
      ["http://baru.localhost:5991/room?x=1#y", "baru.localhost:5991/room"],
      ["baru.localhost:5991/room", "baru.localhost:5991/room"],
      ["localhost:3000", "localhost:3000"],
      ["https://www.example.com/", "www.example.com"],
      ["HTTPS://Example.com/a", "example.com/a"],
      ["about:blank", "about:blank"],
      ["", ""],
    ] as const) {
      expect(hostPath(input)).toBe(out);
      expect(hostPath(hostPath(input))).toBe(out);
    }
  });
});

describe("auditBrowser", () => {
  test("writes one line with cap browser, rule browser:<verb> and only existing detail keys", () => {
    const err = auditBrowser({ verb: "open", decision: "allow", session: "b-abcdef12-1", profile: "admin", agent: "writer", target: "example.com/login", callerId: "abcdef123456" });
    expect(err).toBeNull();
    const [l] = lines();
    expect(l).toMatchObject({ cap: BROWSER_CAP, rule: "browser:open", decision: "allow", tool: "claude-manager", session_id: "abcdef123456" });
    expect(l.detail).toEqual({ agent: "writer", target: "example.com/login", command: "open admin b-abcdef12-1" });
    for (const k of Object.keys(l.detail)) expect(DETAIL_KEYS as readonly string[]).toContain(k);
  });

  test("a paused action is a deny with the reason in the command", () => {
    auditBrowser({ verb: "click", decision: "deny", session: "b-x-1", profile: "admin", agent: "a", target: "", callerId: null, note: "paused" });
    const [l] = lines();
    expect(l).toMatchObject({ decision: "deny", rule: "browser:click", session_id: null });
    expect(l.detail.command).toBe("click admin b-x-1 paused denied");
    expect(l.detail.target).toBeUndefined();
  });

  test("a verb that is not a plain word is not copied into the rule", () => {
    auditBrowser({ verb: "fill hunter2 --password", decision: "allow", session: "b-x-1", profile: "p", agent: "a", target: "", callerId: null });
    const text = readFileSync(policyAuditFilePath(), "utf8");
    expect(text).not.toContain("hunter2");
    expect(lines()[0].rule).toBe("browser:other");
  });
});
