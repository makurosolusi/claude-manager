import { describe, expect, test } from "bun:test";
import { maskDeep, maskText, maskValue } from "../src/claude/secret.mask.ts";
import { MASKED } from "../src/server/claude.types.ts";

// All secrets below are fake, test-only.
const ANT = "sk-ant-api03-AbCdEfGhIjKlMnOp";
const GHP = "ghp_1234567890abcdefABCDEF";

describe("key-name masking", () => {
  for (const key of ["API_TOKEN", "clientSecret", "dbPassword", "apiKey", "api-key", "api_key", "Authorization", "awsCredentials", "private_key", "cookieJar", "sessionId", "session", "sessionValue", "sessionStart", "bearerValue"]) {
    test(key, () => expect(maskValue(key, "plain-looking-value")).toBe(MASKED));
  }
  test("booleans and null under a secret name are kept", () => {
    expect(maskValue("tokenRefresh", true)).toBe(true);
    expect(maskValue("tokenRefresh", null)).toBe(null);
  });
  test("an object under a secret name is masked whole", () => expect(maskValue("auth", { user: "a", pass: "b" })).toBe(MASKED));
  test("only the two hook event names are exempt", () => expect(maskDeep({ hooks: { SessionStart: ["a"], SessionEnd: ["b"] } })).toEqual({ hooks: { SessionStart: ["a"], SessionEnd: ["b"] } }));
  test("an ordinary key is kept", () => expect(maskValue("model", "opus")).toBe("opus"));
});

describe("env and headers containers", () => {
  test("every value is masked by default", () => {
    expect(maskDeep({ env: { FOO: "bar", NESTED: { X: "y" } }, headers: { "X-Thing": "abc" } })).toEqual({ env: { FOO: MASKED, NESTED: { X: MASKED } }, headers: { "X-Thing": MASKED } });
  });
  test("${VAR} references, booleans and short numbers are kept", () => {
    expect(maskDeep({ env: { A: "${HOME}", B: "${PORT:-8080}", C: true, D: 8080, E: "1", F: "1234567", G: 1234567, H: "${A}x" } })).toEqual({
      env: { A: "${HOME}", B: "${PORT:-8080}", C: true, D: 8080, E: "1", F: MASKED, G: MASKED, H: MASKED },
    });
  });
  test("key names win inside containers too", () => expect(maskValue("env", { FOO_TOKEN: "${X}" })).toEqual({ FOO_TOKEN: MASKED }));
});

describe("value patterns", () => {
  const cases: Record<string, string> = {
    anthropic: ANT,
    openai: "sk-proj1234567890",
    github: GHP,
    oauth: "gho_abcdef123456",
    pat: "github_pat_11ABCDEFG_xyz",
    slack: "xoxb-1234-5678-abcd",
    aws: "AKIAABCDEFGHIJKLMNOP",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    bearer: "Bearer abc.def",
    userinfo: "https://user:hunter2@example.test/x",
    query: "https://example.test/x?foo=1&access_token=abc",
    sig: "https://example.test/x?sig=abc",
    hex: "0123456789abcdef0123456789abcdef",
    base64: "QWxhZGRpbjpvcGVuIHNlc2FtZQ1234567890Ab",
  };
  for (const [name, value] of Object.entries(cases)) {
    test(name, () => {
      expect(maskValue("x", value)).toBe(MASKED);
      const out = maskText(`see ${value} here`);
      expect(out.masked).toBe(true);
      expect(out.text).toContain(MASKED);
      expect(out.text).not.toContain(value); // URLs keep their non-secret part in text
    });
  }
  test("text masking keeps the URL around the credential", () => {
    expect(maskText("https://user:hunter2@example.test/x").text).toBe(`https${MASKED}example.test/x`);
    expect(maskText("https://example.test/x?sig=abc").text).toBe(`https://example.test/x${MASKED}`);
  });
  test("plain values, paths and model ids are kept", () => {
    for (const v of ["claude-opus-4-5", "/Users/someone/Documents/very-long-project-name-here/sub", "risk-free", "https://example.test/docs?page=2"]) {
      expect(maskValue("x", v)).toBe(v);
    }
  });
  test("strings inside nested args arrays are masked one by one", () => {
    const server = { command: "npx", args: ["-y", "server", "--key", ANT, ["--nested", GHP]] };
    expect(maskDeep({ mcpServers: { a: server } })).toEqual({ mcpServers: { a: { command: "npx", args: ["-y", "server", "--key", MASKED, ["--nested", MASKED]] } } });
  });
});

describe("prose masking", () => {
  const SHA1 = "0123456789abcdef0123456789abcdef01234567"; // test-only
  const SHA256 = "0123456789abcdef".repeat(4); // test-only
  const DOC = [
    "# claude-smart-model",
    "Default to Bun. Source lives in /Users/someone/Documents/very-long-project-name/src/claude/settings.write.ts.",
    "Branches: feature/v0.8.0-claude-settings-page-integration, fix/very-long-kebab-case-identifier-name-here.",
    `Fixed in commit ${SHA1} (sha-256 ${SHA256}); trace id 123E4567-E89B-12D3-A456-426614174000 and 123e4567-e89b-12d3-a456-426614174000.`,
    "See https://example.test/docs/some/long/path/page?page=2&lang=en for details.",
    "```ts\nconst isVeryLongCamelCaseIdentifierNameForConfig = loadConfigFromDisk();\n```",
    "Short sha 0123abc and a number 1234567890.",
    "Send the token in a Bearer header, not in the URL.",
    "Never commit a conn-string with credentials (`https://user:pass@host`, postgres://username:password@db/x, https://user:<token>@host).",
  ].join("\n");

  test("ordinary docs are not flagged as secrets", () => {
    expect(maskText(DOC, { prose: true })).toEqual({ text: DOC, masked: false });
  });

  test("real keys inside the same docs are still masked", () => {
    for (const key of [ANT, GHP, "AKIAABCDEFGHIJKLMNOP", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl", "Bearer abcdef0123456789.ABCDEF-xyz", "https://user:hunter2@example.test/x", "QWxhZGRpbjpvcGVuIHNlc2FtZQ1234567890Ab", "fedcba9876543210fedcba9876543210"]) {
      const out = maskText(`${DOC}\nkey: ${key}\n`, { prose: true });
      expect(out.masked).toBe(true);
      expect(out.text).not.toContain(key);
    }
  });

  test("a sha is only let through for prose; as a settings value it is still masked", () => {
    expect(maskText(SHA1).masked).toBe(true);
    expect(maskText("https://user:pass@host").masked).toBe(true); // placeholder userinfo passes in prose only
    expect(maskText("a Bearer header").masked).toBe(true); // so does a short word after Bearer
    expect(maskValue("x", SHA1)).toBe(MASKED);
    expect(maskDeep({ env: { REV: SHA1 } })).toEqual({ env: { REV: MASKED } });
  });
});

describe("text masking", () => {
  test("clean text is unchanged and not masked", () => {
    const text = "# Notes\nRun `bun test` before commit.\n";
    expect(maskText(text)).toEqual({ text, masked: false });
  });
  test("any secret flips masked, so the caller serves the file not editable", () => {
    const out = maskText(`token is ${GHP}\nand ${ANT}`);
    expect(out.masked).toBe(true);
    expect(out.text).not.toContain(GHP);
    expect(out.text).not.toContain(ANT);
  });
});
