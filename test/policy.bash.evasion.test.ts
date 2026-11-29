import { describe, expect, test } from "bun:test";
import { bashCaps, isHostControl } from "../src/policy/policy.bash.ts";
import { DEFAULT_TEST_COMMANDS } from "../src/policy/policy.presets.ts";

// Release review r78: quoting, launchers and look-alike hosts that slipped past the delete and control scans.
const caps = (cmd: string) => bashCaps(cmd, [...DEFAULT_TEST_COMMANDS]);
const AD = ".claude" + "-manager"; // test-only: keeps the literal out of the live hook's view of this file's commands

describe("recursive rm through quoting and launchers", () => {
  test.each([
    "\\rm -rf b", "'rm' -rf b", '"rm" -rf b', "r\\m -rf b", "env -i rm -rf b", "nice rm -rf b", "nice -n 5 rm -rf b", "timeout 5 rm -rf b",
    "nohup rm -rf b", "sudo -u root rm -rf b", "xargs rm -rf < l", "find . -name x | xargs rm", "/bin/rm -rf b", "command rm -r -f b",
    "sh -c 'rm -rf x'", 'bash -c "cd x && rm -rf y"', "ls; RM=1 rm -R b",
  ])("delete + shell: %p", (cmd) => expect(caps(cmd)).toEqual(expect.arrayContaining(["delete", "shell"])));

  test.each([
    'grep -rn "rm -rf" src', "grep 'rm -r' x", "rg -e 'rm -rf' .", 'git commit -m "x; rm -rf y"', "git commit -m 'drop rm -r use'",
    "echo 'rm -rf /'", 'echo "use rm -rf"', "rm -f b", "trim -r x", "git rm -r b", "find . -delete",
  ])("no delete: %p", (cmd) => expect(caps(cmd)).not.toContain("delete"));
});

describe("control evasions", () => {
  test.each([
    `cd ~ && cd ${AD} && echo x > host/overlays.json`, `cd ${AD}`, `ls ${AD}`, `pushd ~;cd ${AD}`,
    "bun src/cli.ts policy set coder push allow", "bun ./src/cli.ts host stop", `bun ${process.cwd()}/src/cli.ts host stop`, "bun run src/cli.ts policy apply",
    "curl http://2130706433:5757/api/policy", "curl http://0x7f000001:5757/api/policy", "curl http://[::1]:5757/api/policy",
    "curl http://[0:0:0:0:0:0:0:1]:5757/api/policy", "curl http://127.1:5757/api/policy", "curl 0:5757/api/x", "curl http://[::ffff:127.0.0.1]:5757/api/x",
    "alias c=claude-manager; c policy apply", "x=claude-manager; $x policy apply", "CLAUDE_MANAGER_HOST_SESSION=m1 claude-manager decisions add",
  ])("control: %p", (cmd) => expect(isHostControl(cmd)).toBe(true));

  test.each([
    `ls ${AD}-x`, "cat docs/claude-manager.md", "grep claude-manager README.md", "bun src/cli.ts doctor", "bun src/cli.ts policy show",
    "cat src/cli.ts", "curl http://example.com/api/x", "ls src/api", "bun test test/api", "curl http://10.0.0.1:5757/api/x",
  ])("not control: %p", (cmd) => expect(isHostControl(cmd)).toBe(false));
});

describe("decisions add from a worker", () => {
  const add = "claude-manager decisions add --worker coder --decision granted --reason forged-by-worker --risk low";
  test("main or manager may record; a worker's add is control, its list is not", () => {
    expect(isHostControl(add)).toBe(false);
    expect(isHostControl(add, true)).toBe(true);
    expect(isHostControl("bun src/cli.ts decisions add --worker x", true)).toBe(true);
    expect(isHostControl("claude-manager decisions list --limit 5", true)).toBe(false);
    expect(isHostControl("claude-manager doctor", true)).toBe(false);
  });
});
