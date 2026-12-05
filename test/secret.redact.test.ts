import { describe, expect, test } from "bun:test";
import { commandSummary, REDACTED, redactSecrets } from "../src/policy/secret.redact.ts";

// test-only: every value below is a made-up credential shape, not a real one.
const FAKE = {
  sk: "sk-ant-api03-abcdefghijklmnopqrstuv",
  ghp: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  pat: "github_pat_11ABCDEFG0123456789_abcdefghijkl",
  glpat: "glpat-abcdefghij0123456789",
  slack: "xoxb-1234567890-abcdefghij",
  aws: "AKIAABCDEFGHIJKLMNOP",
  google: "AIzaSyA1234567890abcdefghijklmnopqrstu",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  random: "Zx9Qp2Lm7Rt4Vb8Nc1Kd6Hf3Jg5Ws0Ye",
};

describe("redactSecrets", () => {
  test.each([
    ["URL login", "git clone https://bob:hunter2pass@example.com/r.git", "https://***@example.com/r.git", "hunter2pass"],
    ["secret-named assignment", "API_KEY=abc123 bun run x", "API_KEY=***", "abc123"],
    ["exported token, quoted", 'export GH_TOKEN="tok en"; gh pr list', "GH_TOKEN=***", "tok en"],
    ["password assignment, lower case", "db_password='p a s s' psql", "db_password=***", "p a s s"],
    ["SECRET suffix", "CLIENT_SECRET=shh node app.js", "CLIENT_SECRET=***", "shh"],
    ["--password flag", "mysql --password s3cr3t -u root", "--password ***", "s3cr3t"],
    ["--api-key= flag", "tool --api-key=k3y-value run", "--api-key=***", "k3y-value"],
    ["bearer header", 'curl -H "Authorization: Bearer abcdefgh12345678" x', "Authorization: ***", "abcdefgh12345678"],
    ["bearer outside a header", "http x.test Bearer abcdefgh12345678", "Bearer ***", "abcdefgh12345678"],
    ["sk- key", `echo ${FAKE.sk}`, REDACTED, FAKE.sk],
    ["GitHub token", `gh auth login --with-token ${FAKE.ghp}`, REDACTED, FAKE.ghp],
    ["GitHub fine-grained token", `x ${FAKE.pat}`, REDACTED, FAKE.pat],
    ["GitLab token", `x ${FAKE.glpat}`, REDACTED, FAKE.glpat],
    ["Slack token", `x ${FAKE.slack}`, REDACTED, FAKE.slack],
    ["AWS key id", `aws configure set aws_access_key_id ${FAKE.aws}`, REDACTED, FAKE.aws],
    ["Google API key", `x ${FAKE.google}`, REDACTED, FAKE.google],
    ["JWT", `x ${FAKE.jwt}`, REDACTED, "eyJzdWIiOiIxMjM0NTY3ODkwIn0"],
    ["long random string", `x ${FAKE.random} y`, `x ${REDACTED} y`, FAKE.random],
  ])("%s", (_name, input, shows, hidden) => {
    const out = redactSecrets(input);
    expect(out).toContain(shows);
    expect(out).not.toContain(hidden);
  });

  test("leaves ordinary commands, paths and names alone", () => {
    for (const cmd of [
      "rm -rf dist/qa",
      "git push origin feat/log-detail",
      "bun test test/secret.redact.test.ts",
      "ls /Users/someone/Documents/makuro-solusi/claude-smart-model/src/policy",
      "cd claude-smart-model-feature-branch-with-a-long-name-2026 && bun run build",
      "curl https://example.com/api/v1/items?page=2",
      "git log --author=bip --oneline -5",
      "echo PATH=$PATH",
      "docker run -e NODE_ENV=production app:1.2.3",
      "git checkout 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
      "git show 1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B --stat",
    ]) expect(redactSecrets(cmd)).toBe(cmd);
  });
});

test("hex longer than a git SHA, or hex in a secret-named assignment or flag, is still masked", () => {
  const sha = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
  const long = `${sha}1a2b3c4d5e6f7a8b9c0d1e2f`;
  expect(redactSecrets(`docker pull app@sha256:${long}`)).toBe(`docker pull app@sha256:${REDACTED}`);
  expect(redactSecrets(`API_TOKEN=${sha} run`)).toBe("API_TOKEN=*** run");
  expect(redactSecrets(`deploy --token ${sha}`)).toBe("deploy --token ***");
});

describe("redactSecrets: review cases (P1)", () => {
  const PEM = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAabc\ndef123\n-----END RSA PRIVATE KEY-----";
  const AWS_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKEY"; // test-only, the documented example shape
  test.each([
    ["JSON password", `curl -d '{"password":"pa ss1","user":"bob"}' x`, `"password":***`, "pa ss1"],
    ["JSON api_key, spaced", `echo '{"api_key" : "k-123"}'`, `"api_key" : ***`, "k-123"],
    ["JSON token, number", `x '{"token":12345}'`, `"token":***`, "12345"],
    ["JSON secret, single quotes", `python -c "d={'secret': 'abc def'}"`, `'secret': ***`, "abc def"],
    ["JSON authHeader", `x '{"authHeader":"h1"}'`, `"authHeader":***`, "h1"],
    ["JSON cookie and session", `x '{"Cookie":"c1","session_id":"s1"}'`, `"session_id":***`, "c1"],
    ["curl -u", "curl -u bob:hunter2 https://x", "-u ***", "hunter2"],
    ["curl --user=", "curl --user=bob:hunter2 https://x", "--user=***", "hunter2"],
    ["mysql -pVALUE", "mysql -u root -phunter2 db", "-p***", "hunter2"],
    ["mariadb -p VALUE", "mariadb -h h -p hunter2", "-p ***", "hunter2"],
    ["docker login -p", "docker login -u bob -p hunter2 registry", "-p ***", "hunter2"],
    ["redis-cli -a", "redis-cli -h h -a hunter2 ping", "-a ***", "hunter2"],
    ["--pass=", "openssl x --pass=hunter2", "--pass=***", "hunter2"],
    ["--passphrase space", "gpg --passphrase hunter2 -d f", "--passphrase ***", "hunter2"],
    ["Authorization header", `curl -H "Authorization: token abc def" x`, "Authorization: ***", "abc def"],
    ["X-Api-Key header", `curl -H 'X-Api-Key: k1k2k3' x`, "X-Api-Key: ***", "k1k2k3"],
    ["*-Token header", `curl -H "X-Csrf-Token: t0k" x`, "X-Csrf-Token: ***", "t0k"],
    ["Cookie header", `curl -H "Cookie: sid=abc123" x`, "Cookie: ***", "sid=abc123"],
    ["Set-Cookie header", `echo "Set-Cookie: sid=abc123; HttpOnly"`, "Set-Cookie: ***", "sid=abc123"],
    ["PEM block", `echo "${PEM}" > k.pem`, "***", "MIIEowIBAAKCAQEAabc"],
    ["cut-off PEM block", "echo -----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXk", "echo ***", "b3BlbnNzaC1rZXk"],
    ["AWS secret key (base64 with /)", `aws configure set aws_secret_access_key ${AWS_SECRET}`, "***", AWS_SECRET],
    ["base64 with + and =", "echo dGhpc0lzQVNlY3JldCt2YWx1ZTE5ODc= | base64 -d", "echo ***", "dGhpc0lzQVNlY3JldCt2YWx1ZTE5ODc="],
    ["quoted assignment with spaces", 'PASSWORD="a b c" ./run', "PASSWORD=***", "a b c"],
    ["escaped spaces", String.raw`PASSWORD=a\ b\ c ./run`, "PASSWORD=*** ./run", "b"],
  ])("%s", (_name, input, shows, hidden) => {
    const out = redactSecrets(input);
    expect(out).toContain(shows);
    expect(out).not.toContain(hidden);
  });

  test.each([
    ["URL password with @", "git clone https://bob:p@ss@example.com/r.git", "https://***@example.com/r.git", "p@ss"],
    ["URL password with /", "curl https://bob:pa/ss@example.com/x", "https://***@example.com/x", "pa/ss"],
    ["URL token only after :", "git clone https://:tok123@example.com/r", "https://***@example.com/r", "tok123"],
    ["URL user name only", "git clone https://tok123@example.com/r", "https://***@example.com/r", "tok123"],
    ["sshpass -p v", "sshpass -p hunter2 ssh host", "-p ***", "hunter2"],
    ["sshpass -pv", "sshpass -phunter2 ssh host", "-p***", "hunter2"],
    ["curl -uuser:pass", "curl -ubob:hunter2 https://x", "-u***", "hunter2"],
    ["YAML password", "printf 'password: hunter2\n' > c.yml", "password: ***", "hunter2"],
    ["INI secret", "echo secret = hunter2 >> c.ini", "secret = ***", "hunter2"],
    ["YAML api_token, quoted", `echo 'api_token: "a b"'`, "api_token: ***", "a b"],
    ["short Bearer", "http x Bearer ab12", "Bearer ***", "ab12"],
  ])("%s", (_name, input, shows, hidden) => {
    const out = redactSecrets(input);
    expect(out).toContain(shows);
    expect(out).not.toContain(hidden);
  });

  test("scp-style SSH remotes and @ in a URL path survive", () => {
    for (const cmd of ["git clone git@github.com:org/repo.git", "git remote add origin git@github.com:org/repo", "npm view https://registry.npmjs.org/@scope/pkg"]) {
      expect(redactSecrets(cmd)).toBe(cmd);
    }
  });

  test("a long run of header-name characters stays fast", () => {
    const start = performance.now();
    redactSecrets(`${"a-".repeat(2000)}x`);
    expect(performance.now() - start).toBeLessThan(200);
  });

  test("leaves paths, ports and options of other programs alone", () => {
    for (const cmd of [
      "mkdir -p dist/qa && cp -p a b",
      "docker run -p 8080:80 app",
      "ssh -p 2222 host",
      "ls /Users/Someone/Documents2/Project+Notes/v1",
      "echo '{\"name\":\"app\",\"version\":\"1.2.3\"}'",
      "curl -u bob https://x",
      "git log --format=%H%n%an",
    ]) expect(redactSecrets(cmd)).toBe(cmd);
  });
});

describe("commandSummary", () => {
  test("one line, redacted, capped with an ellipsis", () => {
    const s = commandSummary(`TOKEN=abc\n  echo   ${"x ".repeat(300)}`, 200);
    expect(s.startsWith("TOKEN=*** echo x x")).toBe(true);
    expect(s).toHaveLength(200);
    expect(s.endsWith("…")).toBe(true);
    expect(commandSummary("ls -la", 200)).toBe("ls -la");
  });

  test("a secret is redacted before the cut, so no half of it survives", () => {
    const s = commandSummary(`${"a ".repeat(95)}${FAKE.ghp}`, 200);
    expect(s).not.toContain("ghp_");
    expect(s).toContain(REDACTED);
  });
});
