import { describe, expect, test } from "bun:test";
import { maskText } from "../src/claude/secret.mask.ts";
import { MASKED } from "../src/server/claude.types.ts";

// Every secret below is synthetic, test-only.
const SHA1 = "0123456789abcdef0123456789abcdef01234567"; // test-only
const SHA256 = "0123456789abcdef".repeat(4); // test-only
const both = [{ prose: false }, { prose: true }];

/** Asserts the raw secret never survives, in settings mode and in prose mode. */
function leaks(input: string, secret: string) {
  for (const opts of both) {
    const out = maskText(input, opts);
    expect(out.masked).toBe(true);
    expect(out.text).not.toContain(secret);
    expect(out.text).toContain(MASKED);
  }
}
function clean(input: string) {
  for (const opts of both) expect(maskText(input, opts)).toEqual({ text: input, masked: false });
}

describe("webhook URLs", () => {
  const cases: Record<string, [string, string]> = {
    slack: ["https://hooks.slack.com/services/", "T0000000/B0000000/abcdefghijklmnopqrstuvwx"],
    discord: ["https://discord.com/api/webhooks/", "123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123"],
    outlook: ["https://outlook.office.com/webhook/", "aaaa-bbbb@cccc/IncomingWebhook/dddd/eeee"],
  };
  for (const [name, [host, path]] of Object.entries(cases)) {
    test(`${name}: the path is masked, the host stays`, () => {
      leaks(`post to ${host}${path} now`, path);
      expect(maskText(`${host}${path}`).text).toBe(`${host}${MASKED}`);
    });
  }
  test("a placeholder path and a plain page are kept", () => {
    clean("Use https://hooks.slack.com/services/<your-webhook> or see https://discord.com/developers/docs.");
  });
});

describe("flag and env forms", () => {
  const cases: [string, string][] = [
    ["--api-key hunter2value", "hunter2value"],
    ["--token=hunter2value", "hunter2value"],
    ["-secret hunter2value", "hunter2value"],
    ["--password 'hunter2 value'", "hunter2 value"],
    ["--auth \"hunter2 value\"", "hunter2 value"],
    ["--db-pwd=hunter2value", "hunter2value"],
    ["--key-file ./hunter2value", "hunter2value"], // a path, masked anyway (fail-safe)
    ["MY_SERVICE_TOKEN=hunter2value", "hunter2value"],
    ["db_password = hunter2value", "hunter2value"],
    ["API_KEY=hunter2value --verbose", "hunter2value"],
  ];
  for (const [input, secret] of cases) test(input, () => leaks(`run: ${input}`, secret));

  test("only the value is masked", () => {
    expect(maskText("--api-key hunter2value --verbose").text).toBe(`--api-key ${MASKED} --verbose`);
    expect(maskText("TOKEN=hunter2value").text).toBe(`TOKEN=${MASKED}`);
  });
  test("false positives stay clean", () => {
    clean("bun run dev --keep-data --watch");
    clean("do not monkey patch it; the key is in the config");
    clean("the token in a header, an author and a passport");
    clean("use --max-tokens 4096 or --api-key ${ANTHROPIC_KEY} or API_KEY=${KEY}");
    clean("if (token === other) return;"); // code: `===` is not an assignment
  });
  test("a placeholder value is kept in prose only", () => {
    expect(maskText("API_KEY=<your-key>", { prose: true }).masked).toBe(false);
    expect(maskText("--token xxxxxx", { prose: true }).masked).toBe(false);
    expect(maskText("API_KEY=<your-key>").masked).toBe(true);
  });
});

describe("prefixed tokens", () => {
  const cases: Record<string, string> = {
    gitlab: "glpat-abcdefghijklmnopqrst",
    stripeLive: "sk_live_abcdefgh",
    stripeRestricted: "rk_test_abcdefghijklmnop",
    xai: "xai-abcdefghijklmnopqrstuvwxyz",
    openaiProject: "sk-proj-abcdefghijkl",
    google: "AIzaabcdefghijklmnopqrstuvwxyz0123456",
    npm: "npm_abcdefghijklmnopqrstuvwxyz",
    pypi: "pypi-abcdefghijklmnopqrstuvwxyz",
    huggingFace: "hf_abcdefghijklmnopqrstuvwxyz",
    digitalOcean: "dop_v1_abcdefghijklmnop0123",
    shopify: "shpat_abcdefghijklmnop0123",
  };
  for (const [name, value] of Object.entries(cases)) {
    test(`${name} (all lowercase after the prefix)`, () => leaks(`token ${value} end`, value));
  }
  test("lookalikes are kept", () => {
    clean("set npm_config_cache and hf_hub_download, the risk-free sk_live_ prefix, a task-force-name, AIza");
    clean("see pypi-mirror and glpat-short");
  });
});

describe("PEM blocks", () => {
  const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
  test("the whole block becomes one mask", () => {
    const pem = `-----BEGIN PRIVATE KEY-----\n${body}\nline2abc\n-----END PRIVATE KEY-----`;
    leaks(`before\n${pem}\nafter`, body);
    expect(maskText(`before\n${pem}\nafter`).text).toBe(`before\n${MASKED}\nafter`);
    expect(maskText(`-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`).text).toBe(MASKED);
    expect(maskText(`-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----`).text).toBe(MASKED);
  });
  test("a BEGIN without an END masks to the end of the text", () => {
    leaks(`intro\n-----BEGIN EC PRIVATE KEY-----\n${body}\nstill key material`, "still key material");
    expect(maskText(`intro\n-----BEGIN EC PRIVATE KEY-----\n${body}`).text).toBe(`intro\n${MASKED}`);
  });
  test("a public key block is not a private key", () => {
    clean("-----BEGIN PUBLIC KEY-----\nshort\n-----END PUBLIC KEY-----");
  });
});

describe("credential query params", () => {
  for (const q of ["password=hunter2value", "passwd=hunter2value", "pwd=hunter2value", "auth=hunter2value", "access_token=hunter2value", "api_key=hunter2value"]) {
    test(q, () => {
      leaks(`https://example.test/x?lang=en&${q}`, "hunter2value");
      expect(maskText(`https://example.test/x?lang=en&${q}`).text).toStartWith("https://example.test/x?lang=en");
    });
  }
  test("ordinary params are kept", () => clean("https://example.test/x?page=2&lang=en"));
});

describe("hash exemption in prose needs a hash context", () => {
  const exempt: Record<string, string> = {
    commit: `Fixed in commit ${SHA1}.`,
    "commit in code span": `Fixed in commit \`${SHA1}\`.`,
    sha1: `sha1: ${SHA1}`,
    sha256: `sha256:${SHA256}`,
    "sha-256 words": `(sha-256 ${SHA256})`,
    hash: `the hash ${SHA1} is pinned`,
    at: `pkg@${SHA1}`,
    pound: `see #${SHA1}`,
    "git log line": `* ${SHA1} feat(auth): add refresh\n| ${SHA1} fix: x`,
    "git fence": `\`\`\`git\n${SHA1}\n\`\`\``,
    "diff fence": `\`\`\`diff\nindex ${SHA1}\n\`\`\``,
  };
  for (const [name, text] of Object.entries(exempt)) {
    test(`${name}: kept in prose`, () => expect(maskText(text, { prose: true })).toEqual({ text, masked: false }));
  }
  const bare: Record<string, string> = {
    "after key": `key: ${SHA1}`,
    "bare 64": `value ${SHA256}`,
    "plain line": `\n${SHA1}\n`,
    "bare code span": `use \`${SHA1}\` here`,
    "ts fence": `\`\`\`ts\nconst k = "${SHA1}";\n\`\`\``,
    "after a closed git fence": `\`\`\`git\nx\n\`\`\`\nthe secret ${SHA256}`,
  };
  for (const [name, text] of Object.entries(bare)) {
    test(`${name}: masked even in prose`, () => {
      const secret = text.match(/[0-9a-f]{40,64}/)![0];
      leaks(text, secret);
    });
  }
  test("settings mode never exempts a hash", () => {
    const out = maskText(`commit ${SHA1}`);
    expect(out.masked).toBe(true);
    expect(out.text).not.toContain(SHA1);
  });
  test("an uppercase hex run is never a hash", () => leaks(`commit ${SHA1.toUpperCase()}`, SHA1.toUpperCase()));
});

describe("a representative doc stays clean, and one secret flips it", () => {
  const DOC = [
    "# claude-smart-model",
    "Source lives in /Users/someone/Documents/very-long-project-name/src/claude/settings.write.ts.",
    "Ids: feature/v0.8.0-claude-settings-page-integration, fix/very-long-kebab-case-identifier-name-here.",
    "Trace 123e4567-e89b-12d3-a456-426614174000 and 123E4567-E89B-12D3-A456-426614174000.",
    `Fixed in commit ${SHA1}; lockfile sha256: ${SHA256}.`,
    "Docs: https://example.test/docs/some/long/path/page?page=2&lang=en, git clone https://example.test/org/repo.git",
    "Webhooks go in env vars: SLACK_WEBHOOK=${SLACK_WEBHOOK}, see https://api.slack.com/messaging/webhooks.",
    "Run `bun run dev --keep-data --port 3000`; do not monkey patch, the key is in the config.",
    "```ts\nconst isVeryLongCamelCaseIdentifierNameForConfig = loadConfigFromDisk();\n```",
    "```sh\nbun test --watch\n```",
    "Use the token in a Bearer header, never `https://user:pass@host`.",
  ].join("\n");

  test("no false positives", () => expect(maskText(DOC, { prose: true })).toEqual({ text: DOC, masked: false }));
  for (const secret of ["glpat-abcdefghijklmnopqrst", "https://hooks.slack.com/services/T000/B000/abcdefghijkl", "--api-key hunter2value", SHA1.replace("0", "f")]) {
    test(`flips masked for ${secret.slice(0, 12)}`, () => {
      const out = maskText(`${DOC}\nconfig: ${secret}\n`, { prose: true });
      expect(out.masked).toBe(true);
      expect(out.text).not.toContain(secret.split(" ").pop()!.replace("https://hooks.slack.com/services/", ""));
    });
  }
});
