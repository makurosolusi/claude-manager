import { describe, expect, test } from "bun:test";
import { isHostControl, isOwnerOnly } from "../src/policy/policy.bash.ts";
import { stripCommitMessages } from "../src/policy/policy.bash.commit.ts";
import { OWNER_ONLY_TOKENS } from "../src/policy/policy.presets.ts";

const ownerOnly = (cmd: string) => isOwnerOnly(cmd, new Set(OWNER_ONLY_TOKENS));
const heredoc = (delim: string, body: string) => `git commit -m "$(cat <<${delim}\n${body}\nEOF\n)"`;

describe("commit messages don't trigger the owner-only check", () => {
  test.each([
    `git commit -m "docs: explain push"`,
    `git -C . commit -m 'publish notes'`,
    `git commit -m deploy`,
    `git commit --message "release notes"`,
    `git commit --message='push docs'`,
    `git commit -am "fix push"`,
    `git commit -s -m "a" -m 'push b'`,
    `git -c user.name=x --no-pager commit -m 'push'`,
    heredoc("'EOF'", "feat: push\n\nnotes about deploy"),
    heredoc(`"EOF"`, "push"),
    `git add . && git commit -m "push"`,
  ])("not owner-only: %p", (cmd) => {
    expect(ownerOnly(cmd)).toBe(false);
  });

  test.each([
    `git commit -m "x" && git push`,
    `git commit -m "x"; git push`,
    `git commit -m "$(git push)"`,
    `git commit -m "a \`git push\`"`,
    `git commit -m "a\\" ; git push"`,
    heredoc("EOF", "$(git push)"),
    heredoc("EOF", "push"),
    `git commit -m 'a'" push"`,
    `git commit -F - <<'EOF'\npush\nEOF`,
    `echo "x; git commit -m '"; git push; echo "'"`,
    `echo git commit -m push`,
    `git log -m push`,
    `git commit --amend push`,
    `git push -m 'x'`,
    `git commit -m "$(cat <<'EOF'\npush\nEOF\n)" ; git push`,
    `git commit -m "$(cat <<'EOF'\nEOF\n)"git push`,
  ])("still owner-only: %p", (cmd) => {
    expect(ownerOnly(cmd)).toBe(true);
  });

  test("host-control scan sees the stripped text too", () => {
    expect(isHostControl(`git commit -m "claude-manager policy set x"`)).toBe(false);
    expect(isHostControl(`git commit -m x && claude-manager policy set x`)).toBe(true);
  });

  test("stripping replaces only the message argument", () => {
    expect(stripCommitMessages(`git commit -m "a push" --no-verify`)).toBe(`git commit -m '' --no-verify`);
    expect(stripCommitMessages(`git commit --message=push`)).toBe(`git commit --message=''`);
    expect(stripCommitMessages(`ls -m push`)).toBe(`ls -m push`);
  });
});
