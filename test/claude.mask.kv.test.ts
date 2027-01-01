import { describe, expect, test } from "bun:test";
import { maskText } from "../src/claude/secret.mask.ts";
import { KV_RE } from "../src/claude/secret.patterns.ts";
import { MASKED } from "../src/server/claude.types.ts";

// Every secret below is synthetic, test-only.
const both = [{ prose: false }, { prose: true }];

/** The raw secret never survives, in settings mode and in prose mode. */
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

describe("key: value forms", () => {
  const cases: [string, string][] = [
    ['{"password": "hunter2pass"}', "hunter2pass"], // test-only
    ["api_key: abcdef123456", "abcdef123456"], // test-only
    ["  client-secret: 'abcdef123456'", "abcdef123456"], // test-only
    ['"apiKey":"abcdef123456"', "abcdef123456"], // test-only
    ["db_pwd: s3cr3tvalue", "s3cr3tvalue"], // test-only
    ["Authorization: Token abcdef123456", "abcdef123456"], // test-only
    ["X-Auth-Token: abcdef123456", "abcdef123456"], // test-only
    ['"private_key": "line one with spaces"', "line one with spaces"], // test-only
    ["access-key: abcdef123456", "abcdef123456"], // test-only
    ["credentials: hunter2!x", "hunter2!x"], // test-only
  ];
  for (const [input, secret] of cases) test(input, () => leaks(`config\n${input}\nend`, secret));

  test("only the value is masked", () => {
    expect(maskText("api_key: abcdef123456").text).toBe(`api_key: ${MASKED}`);
    expect(maskText('"password": "hunter2pass"').text).toBe(`"password": ${MASKED}`);
  });

  test("placeholders, counts and flag words are kept", () => {
    clean("token: 5000");
    clean("secret: true");
    clean("password: ${DB_PASSWORD}");
    clean('"api_key": "${API_KEY}"');
  });
  test("prose placeholders are kept, settings values still mask them", () => {
    for (const v of ["<your-key>", "xxxxxxxx", "...", '"<your-key>"']) {
      expect(maskText(`api_key: ${v}`, { prose: true })).toEqual({ text: `api_key: ${v}`, masked: false });
      expect(maskText(`api_key: ${v}`).masked).toBe(true);
    }
  });
  test("prose sentences with a secret-ish key stay clean (settings values fail safe instead)", () => {
    for (const s of ["Authentication: see below", "Authentication: handled by the proxy", "Token: Required", "Password: optional", "Auth: none"]) {
      expect(maskText(s, { prose: true })).toEqual({ text: s, masked: false });
    }
    clean("Author: Jane Doe and Authors: Maintainers");
    expect(maskText("Authentication: see below").masked).toBe(true);
  });
  test("prose quoted value is an explicit assignment, short quoted words are kept", () => {
    expect(maskText('"password": "correcthorse"', { prose: true }).masked).toBe(true); // test-only
    expect(maskText('"token": "abc"', { prose: true }).masked).toBe(false);
  });
  test("an already masked prefix is not masked twice", () => {
    expect(maskText("Authorization: Bearer abcdef0123456789").text).toBe(`Authorization: ${MASKED}`);
  });
});

describe("key: value pattern starts only at a quote or the start of a word", () => {
  /** KV_RE as it was, trying every letter of a word as a start. */
  const OLD_KV_RE =
    /(["']?[\w.-]*(?:token|secret|passw|pwd|api[-_]?key|apikey|auth(?!ors?\b)|credential|private[-_]?key|access[-_]?key|client[-_]?secret)[\w.-]*["']?[ \t]*:[ \t]*)("[^"\n]*"|'[^'\n]*'|\$\{[^}]*\}|(?:(?:Basic|Bearer|Token|Digest)[ \t]+)?[^\s,}"']+)/gi;
  const found = (re: RegExp, s: string) => [...s.matchAll(re)].map((m) => [m.index, m[1], m[2]]);

  test("finds the same as the old pattern in 20,000 awkward texts", () => {
    const parts = ["token", "Secret", "passw", "auth", "author", "api_key", "api-key", "a.b", "-", "_", ".", ":", " ", "\t"];
    parts.push('"', "'", "${", "}", ",", "\n", "Bearer ", "Basic ", "abc123", "=", "é"); // test-only
    let seed = 2773;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    let hits = 0;
    for (let i = 0; i < 20_000; i++) {
      const text = Array.from({ length: 2 + next(14) }, () => parts[next(parts.length)]).join("");
      const old = found(OLD_KV_RE, text);
      hits += old.length;
      expect({ text, found: found(KV_RE, text) }).toEqual({ text, found: old });
    }
    expect(hits).toBeGreaterThan(500);
  });

  test("a key right after a closing quote is masked", () => leaks('x: "abc"token: hunter2pass', "hunter2pass")); // test-only
  test("a key right after a closing brace is masked", () => leaks("a: ${X}password: hunter2pass", "hunter2pass")); // test-only
  test("quoted and dotted key names are masked", () => {
    leaks('"api_key": "hunter2pass"', "hunter2pass"); // test-only
    leaks("'api_key': 'hunter2pass'", "hunter2pass"); // test-only
    leaks("my.app-token:hunter2pass", "hunter2pass"); // test-only
  });
  test("an author is not a secret", () => {
    const text = '"author": "Jane Doe Smith"';
    expect(found(KV_RE, text)).toEqual([]);
    clean(text);
  });
  test("long lines of dashes and letters answer at once", () => {
    const lines = ["-".repeat(20_000), "x".repeat(20_000)];
    const start = performance.now();
    for (const line of lines) maskText(line);
    expect(performance.now() - start).toBeLessThan(200);
  });
  test("empty text", () => expect(maskText("")).toEqual({ text: "", masked: false }));
});

describe("Basic, Bearer and GitHub token prefixes", () => {
  test("Basic credentials", () => leaks("Authorization: Basic dXNlcjpwYXNzd29yZA", "dXNlcjpwYXNzd29yZA")); // test-only
  test("bare Basic credentials", () => leaks("send Basic dXNlcjpwYXNzd29yZA now", "dXNlcjpwYXNzd29yZA")); // test-only
  test("Bearer 8+ chars", () => leaks("header Bearer abcdefgh", "abcdefgh")); // test-only
  test("lowercase ghs_ and the other gh prefixes", () => {
    for (const p of ["ghs", "ghu", "ghr", "gho", "ghp"]) {
      const token = `${p}_${"a1b2c3d4e5".repeat(4).slice(0, 36)}`; // test-only
      leaks(`token ${token} end`, token);
    }
  });
  test("prose words after Basic or Bearer are kept", () => {
    for (const v of ["Basic authentication", "Basic Authentication is weak", "a Bearer header", "Bearer tokens"]) {
      expect(maskText(v, { prose: true }).masked).toBe(false);
    }
  });
  test("a short ghs_ lookalike is kept", () => clean("use ghs_short or ghx_" + "a".repeat(30)));
});

describe("AWS secret access key", () => {
  const KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"; // test-only
  test("JSON key with slashes", () => leaks(`{"SecretAccessKey": "${KEY}"}`, KEY));
  test("bare 40-char run next to secret or aws", () => {
    leaks(`the aws secret ${KEY} here`, KEY);
    leaks(`Secret: ${KEY}`, KEY);
  });
  test("the same run far from any aws context is not forced", () => {
    expect(maskText(`checksum ${KEY} done`, { prose: true }).text).toContain(KEY);
  });
  test("a 40-char lowercase path next to aws is kept", () => {
    clean("aws config in /usr/local/share/very-long-dir/aaaaaaaa/bin");
  });
});

describe("CLI auth flags", () => {
  const cases: [string, string][] = [
    ["curl -u admin:hunter2 https://example.test", "hunter2"],
    ["curl --user admin:hunter2 https://example.test", "hunter2"],
    ["curl --user=admin:hunter2 https://example.test", "hunter2"],
    ["curl --proxy-user admin:hunter2 https://example.test", "hunter2"],
    ["curl -u 'admin:hunter2 pass' https://example.test", "hunter2 pass"],
    ["mysql -u root -phunter2 mydb", "hunter2"],
    ["mysqldump -h db -uroot -phunter2 mydb", "hunter2"],
    ["mysql --password=hunter2 mydb", "hunter2"],
    ["PGPASSWORD=hunter2 psql -h db", "hunter2"],
    ["export PGPASSWORD='hunter2 pass'", "hunter2 pass"],
  ]; // all test-only
  for (const [input, secret] of cases) test(input, () => leaks(input, secret));

  test("only the password is masked", () => {
    expect(maskText("curl -u admin:hunter2 https://example.test").text).toBe(`curl -u admin:${MASKED} https://example.test`);
    expect(maskText("mysql -u root -phunter2 mydb").text).toBe(`mysql -u root -p${MASKED} mydb`);
  });
  test("lookalikes stay clean", () => {
    clean("git push -u origin main");
    clean("curl -u admin https://example.test");
    clean("curl --user admin:${PASS} https://example.test");
    clean("mysql -u root -p mydb");
    clean("find . -print -name x");
    clean("mkdir -p out/dir");
    clean("psql -p 5432 -h db");
    clean("mysql -p3000 mydb");
  });
});
