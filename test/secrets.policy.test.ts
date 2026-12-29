import { describe, expect, test } from "bun:test";
import { isSecretPath } from "../src/policy/policy.eval.paths.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { changesProtection, touchesSecret } from "../src/policy/policy.three.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Protection blocks agent calls that read the secret vault directly; `secret exec` and `secret list` stay free.
useTempHome();
const { call, bash } = useProject();
const on = () => snapshotFor("ask");
const touches = (command: string) => shellCalls(command, "sh").some(touchesSecret);

describe("direct reads of the vault count as touching a secret", () => {
  test.each([
    "security find-generic-password -s claude-manager -a noc-sudo -w",
    "/usr/bin/security find-generic-password -a noc-sudo -w",
    "security dump-keychain -d",
    "security -i",
    "echo find-generic-password | security -i",
    "secret-tool lookup service claude-manager account noc-sudo",
    "cat ~/.claude-manager/secrets/noc-sudo",
    "grep -r . ~/.claude-manager/secrets",
    "cp ~/.claude-manager/secrets/noc-sudo /tmp/x",
  ])("%s", (command) => expect(touches(command)).toBe(true));

  test.each([
    "claude-manager secret list",
    "claude-manager secret exec noc-sudo --env X -- ssh noc-1 ls",
    "security list-keychains",
    "cat ~/.claude-manager/secrets.json",
  ])("free: %s", (command) => expect(touches(command)).toBe(false));

  test("the Read tool on a vault file asks for the secrets cap", () => {
    expect(isSecretPath("/Users/u/.claude-manager/secrets/noc-sudo")).toBe(true);
    const r = call(on(), "coder", "Read", { file_path: `${process.env.HOME}/.claude-manager/secrets/noc-sudo` });
    expect(`${r.decision}:${r.cap}`).toBe("ask:secrets");
  });

  test("the whole decision for a Bash read of the Keychain is ask:secrets", () => {
    const r = bash(on(), "coder", "security find-generic-password -s claude-manager -a x -w");
    expect(`${r.decision}:${r.cap}`).toBe("ask:secrets");
  });
});

describe("lessons add and rm are a worker's no, the manager's yes", () => {
  const changes = (command: string, worker: boolean) => shellCalls(command, "sh").some((c) => changesProtection(c, worker, undefined));
  test.each(["claude-manager lessons add --role coder x", "claude-manager lessons rm l-1"])("worker: %s", (command) => expect(changes(command, true)).toBe(true));
  test.each(["claude-manager lessons add --role coder x", "claude-manager lessons rm l-1", "claude-manager lessons list"])("manager: %s is free", (command) => expect(changes(command, false)).toBe(false));
  test("a worker may still list", () => expect(changes("claude-manager lessons list", true)).toBe(false));
});

describe("a second look (rethink) is the manager's; a worker may only read it", () => {
  const changes = (command: string, worker: boolean) => shellCalls(command, "sh").some((c) => changesProtection(c, worker, undefined));
  const writes = ["new --task T-1", "save --task T-1 --file -", "try --task T-1 --way 2", "result --task T-1 --way 1 --outcome failed", "skip --task T-1 --why x"].map((a) => `claude-manager rethink ${a}`);
  test.each(writes)("worker: %s", (command) => expect(changes(command, true)).toBe(true));
  test.each([...writes, "claude-manager rethink list"])("manager: %s is free", (command) => expect(changes(command, false)).toBe(false));
  test("a worker may still list", () => expect(changes("claude-manager rethink list --task T-1", true)).toBe(false));
});

describe("secret set and rm from an agent session need the owner", () => {
  const changes = (command: string) => shellCalls(command, "sh").some((c) => changesProtection(c, false, undefined));
  test.each(["claude-manager secret set tok", "claude-manager secret rm tok"])("%s", (command) => expect(changes(command)).toBe(true));
  test.each(["claude-manager secret list", "claude-manager secret exec tok -- true"])("%s is free", (command) => expect(changes(command)).toBe(false));
});
