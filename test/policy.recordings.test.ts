import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { touchesSecret } from "../src/policy/policy.three.ts";
import { readsVaultAfterCd } from "../src/policy/policy.vault.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// People's voices (`~/.claude-manager/recordings`) get the protection of the secret vault: an agent's direct read asks for `secrets`.
useTempHome();
const { ctx, call, bash } = useProject();
const REC = "recordings/0a1b2c3d4e5f";
const reads = (command: string) => shellCalls(command, "sh").some(touchesSecret);
const afterCd = (command: string) => readsVaultAfterCd(shellCalls(command, "sh"));

describe("the Read tool", () => {
  test.each(["rec.json", "0001.webm"])("on %s asks for the secrets cap", (file) => {
    const r = call(snapshotFor("ask"), "coder", "Read", { file_path: join(ctx.home, ".claude-manager", REC, file) });
    expect(`${r.decision}:${r.cap}`).toBe("ask:secrets");
  });

  test.each(["off", "ask", "manager"] as const)("under protection `%s` the answer is the one for the secret vault", (protect) => {
    for (const tool of ["Read", "Edit", "Grep"]) {
      const at = (path: string) => {
        const file = join(ctx.home, ".claude-manager", path);
        const { decision, cap, rule } = call(snapshotFor(protect), "coder", tool, { file_path: file, path: file });
        return { decision, cap, rule };
      };
      expect(at(REC)).toEqual(at("secrets/x"));
    }
  });

  test("through a link to the recordings folder", () => {
    const dir = join(ctx.home, ".claude-manager", REC);
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(ctx.home, ".claude-manager", "recordings"), join(ctx.outside, "all"));
    symlinkSync(dir, join(ctx.outside, "one"));
    for (const path of [join(ctx.outside, "all", "0a1b2c3d4e5f"), join(ctx.outside, "one")]) {
      expect(call(snapshotFor("ask"), "coder", "Read", { file_path: path }).cap).toBe("secrets");
    }
  });
});

describe("the shell", () => {
  test.each([
    `cat ~/.claude-manager/${REC}/rec.json`,
    `cat $HOME/.claude-manager/./${REC}/rec.json`,
    `cat ~/.CLAUDE-MANAGER/Recordings/0a1b2c3d4e5f/rec.json`,
    "cat ~/.claude-manager/rec*/0a1b2c3d4e5f/rec.json",
    "cp -r ~/.claude-manager/recordings /tmp/x",
    `sh < ~/.claude-manager/${REC}/rec.json`,
    `echo hi > ~/.claude-manager/${REC}/rec.json`,
    "rm -rf ~/.claude-manager/recordings",
    "ln -s ~/.claude-manager/recordings /tmp/r",
  ])("counts as touching a secret: %s", (c) => expect(reads(c)).toBe(true));

  test.each([
    `cd ~/.claude-manager && cat ${REC}/rec.json`,
    `cd ~/.claude-manager; cat ./${REC}/rec.json`,
    `pushd ~/.claude-manager/tmp; cat ../${REC}/rec.json`,
    "cd ~/.claude-manager && cat rec*/0a1b2c3d4e5f/rec.json",
  ])("cd, then a relative path: %s", (c) => expect(afterCd(c)).toBe(true));

  test.each([
    "cat x && cd ~/.claude-manager/recordings && cat 0a1b2c3d4e5f/rec.json",
    `cd ~/.claude-manager && cat ${REC}/rec.json`,
    `cat ~/.claude-manager/${REC}/rec.json`,
  ])("the whole decision asks: %s", (c) => {
    const r = bash(snapshotFor("ask"), "coder", c);
    expect(`${r.decision}:${r.cap}`).toBe("ask:secrets");
  });
});

describe("what stays as it was", () => {
  test.each([
    "cat ~/.claude-manager/recordings.json",
    "cat recordings/a.wav",
    "ls src/recordings",
    "cat ~/music/recordings/a.wav",
  ])("free: %s", (c) => expect(reads(c)).toBe(false));
  test("free after cd elsewhere", () => expect(afterCd("cd ~/.claude-manager && cd /tmp && cat recordings/x")).toBe(false));
  test("the secret vault is still covered", () => {
    expect(reads("cat ~/.claude-manager/secrets/x")).toBe(true);
    expect(afterCd("cd ~/.claude-manager && cat secrets/x")).toBe(true);
  });
});
