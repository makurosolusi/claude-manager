import { expect, test } from "bun:test";
import { fingerprint, redact, redactFeedback } from "../src/feedback/feedback.redact.ts";

// test-only values
const ctx = { home: "/Users/alice", project: "/Users/alice/work/acme-billing", secrets: ["s3cr3t-vault-value"] };

test("absolute paths become <path>, URLs and single words stay", () => {
  const out = redact("crash in /Users/alice/work/acme-billing/src/a.ts and C:\\Users\\bob\\x.ts, see https://example.com/a/b and /health", ctx);
  expect(out).toContain("crash in <path> and <path>");
  expect(out).toContain("https://example.com/a/b");
  expect(out).toContain("/health");
  expect(out).not.toContain("alice");
});

test("home and project names become <project>, but claude-manager stays readable", () => {
  const out = redact("acme-billing broke when alice ran claude-manager doctor", ctx);
  expect(out).toBe("<project> broke when <project> ran claude-manager doctor");
});

test("vault values and secret-shaped text are masked", () => {
  const out = redact("token s3cr3t-vault-value and sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", ctx);
  expect(out).not.toContain("s3cr3t-vault-value");
  expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});

test("title is one cut line, body is cut to the server limit", () => {
  const r = redactFeedback("a\nb\u001b[31m" + "x".repeat(300), "y".repeat(9000), ctx);
  expect(r.title).not.toMatch(/[\n\u001b]/);
  expect(r.title.length).toBe(120);
  expect(r.body.length).toBe(8000);
});

test("fingerprint ignores case, punctuation and spacing, but not kind", () => {
  expect(fingerprint("bug", "Doctor  crashes!")).toBe(fingerprint("bug", "doctor crashes"));
  expect(fingerprint("bug", "doctor crashes")).not.toBe(fingerprint("idea", "doctor crashes"));
  expect(fingerprint("bug", "doctor crashes")).not.toBe(fingerprint("bug", "doctor hangs"));
});

test("~ paths, Unicode segments and quoted paths with spaces become <path>", () => {
  expect(redact("see ~/work/secret-client2/src/a.ts now", ctx)).toBe("see <path> now");
  expect(redact("at /Users/josé/work/x/y.ts failed", ctx)).toBe("at <path> failed");
  expect(redact('opened "/Users/bob/My Client/app.ts" and \'C:\\Users\\bob\\My Docs\\x.ts\'', ctx)).toBe("opened <path> and <path>");
  expect(redact("run `~/my dir/x`", ctx)).toBe("run <path>");
  expect(redact("a/b and ~ alone, 5 / 6", ctx)).toBe("a/b and ~ alone, 5 / 6");
});
