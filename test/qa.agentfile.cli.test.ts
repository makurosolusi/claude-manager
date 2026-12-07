import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// QA: the agent-file flow as a user runs it, through the real CLI (`bun src/cli.ts`), with a sender HOME and a receiver HOME.
// The agent-session guard is lifted (CLAUDECODE unset) because these runs play the owner at a terminal.

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const root = mkdtempSync(join(tmpdir(), "qa-agentfile-"));
const home = (who: string) => join(root, who);
const work = join(root, "work");
const NAME = "qa-agent";

function run(who: "sender" | "receiver", args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home(who), USERPROFILE: home(who), CLAUDE_MANAGER_HOME: join(home(who), ".cm"), NODE_ENV: "test" };
  for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION", "CLAUDE_CONFIG_DIR"]) delete env[k];
  const p = Bun.spawnSync(["bun", CLI, ...args], { env, cwd: work, stdin: new Blob([""]) });
  return { code: p.exitCode, out: `${p.stdout}${p.stderr}` };
}
const sender = (...a: string[]) => run("sender", a);
const receiver = (...a: string[]) => run("receiver", a);
const skillDir = (who: string, name = NAME) => join(home(who), ".claude", "skills", name);
const agentFile = (name: string) => join(work, name);
const readAgent = (name: string) => JSON.parse(readFileSync(agentFile(name), "utf8"));

function writeSkill(who: string, script: string, name = NAME) {
  const dir = skillDir(who, name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: does qa things\n---\nBody\n`);
  writeFileSync(join(dir, "scripts", "run.sh"), script);
  chmodSync(join(dir, "scripts", "run.sh"), 0o755);
}

beforeAll(() => {
  for (const d of [home("sender"), home("receiver"), work]) mkdirSync(d, { recursive: true });
  writeSkill("sender", "#!/bin/sh\necho hi\n");
  writeFileSync(join(work, "agent.md"), `---\nname: ${NAME}\ndescription: QA agent\ntools: Read, Grep\n---\nYou are a QA agent.\n`);
  expect(sender("agents", "create", "--name", NAME, "--prompt", join(work, "agent.md")).code).toBe(0);
  expect(sender("agents", "edit", NAME, "--skills", NAME).code).toBe(0);
  expect(sender("export", NAME, "--out", agentFile("v1.agent")).code).toBe(0);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("sender: export", () => {
  test("writes valid JSON in the documented format with the skill folder and script mode", () => {
    const f = readAgent("v1.agent");
    expect(f.format).toBe("claude-manager/agent");
    expect(f.formatVersion).toBe(1);
    expect(f.agent.content).toContain("skills:\n  - qa-agent");
    const modes = Object.fromEntries(f.files.map((x: { path: string; mode: string }) => [x.path, x.mode]));
    expect(modes).toEqual({ "SKILL.md": "0644", "scripts/run.sh": "0755" });
  });

  test("refuses to overwrite without --force", () => {
    const r = sender("export", NAME, "--out", agentFile("v1.agent"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("--force");
  });

  // Owner rule: one bundled skill per agent (the one named like it); other preloaded skills are listed as not included.
  test("an agent preloading another skill exports, says which skills are not included, and the receiver is warned", () => {
    writeSkill("sender", "#!/bin/sh\necho other\n", "helper-skill");
    expect(sender("agents", "create", "--name", "uses-helper", "--description", "x", "--tools", "Read", "--skills", "helper-skill").code).toBe(0);
    const r = sender("export", "uses-helper", "--out", agentFile("uses-helper.agent"));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Not included: helper-skill");
    expect(readAgent("uses-helper.agent").files).toEqual([]);
    const p = receiver("hire", agentFile("uses-helper.agent"));
    expect(p.out).toContain("Needs skills you don't have: helper-skill");
    writeSkill("receiver", "#!/bin/sh\necho other\n", "helper-skill");
    expect(receiver("hire", agentFile("uses-helper.agent")).out).not.toContain("Needs skills");
  });

  test("a secret in the skill script refuses the export and names file:line", () => {
    writeSkill("sender", "#!/bin/sh\nexport API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF\n");
    const r = sender("export", NAME, "--out", agentFile("secret.agent"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("scripts/run.sh:2");
    expect(existsSync(agentFile("secret.agent"))).toBe(false);
    writeSkill("sender", "#!/bin/sh\necho hi\n");
  });
});

describe("receiver: install, same, update, downgrade, damage", () => {
  const skillFile = (f: string) => join(skillDir("receiver"), f);

  test("copies a channel mangled it (renamed, .AGENT, .agent.txt, CRLF + BOM) preview as Unverified and need --accept-code", () => {
    const text = readFileSync(agentFile("v1.agent"), "utf8");
    writeFileSync(agentFile("qa-agent (1).agent"), text);
    writeFileSync(agentFile("QA.AGENT"), text);
    writeFileSync(agentFile("qa-agent.agent.txt"), text);
    writeFileSync(agentFile("crlf.agent"), `﻿${text.replace(/\n/g, "\r\n")}`);
    for (const f of ["qa-agent (1).agent", "QA.AGENT", "qa-agent.agent.txt", "crlf.agent"]) {
      const r = receiver("hire", agentFile(f), "--yes");
      expect(r.out).toContain("Unverified");
      expect(r.code).toBe(1);
      expect(r.out).toContain("--accept-code");
    }
    expect(existsSync(skillFile("SKILL.md"))).toBe(false);
  });

  test("installs with --accept-code: agent md, skill folder, script mode 0755, same sha", () => {
    const r = receiver("hire", agentFile("qa-agent (1).agent"), "--accept-code", "--yes");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`hired ${NAME}`);
    expect(receiver("install").code).toBe(0);
    const md = readFileSync(join(home("receiver"), ".claude", "agents", `${NAME}.md`), "utf8");
    expect(md).toContain(`name: ${NAME}`);
    expect(md).toContain(`skills:\n  - ${NAME}`);
    // Windows has no exec bit: the installed file reports 0666 there, and the 0755 lives only in the agent file.
    if (process.platform !== "win32") expect(statSync(skillFile("scripts/run.sh")).mode & 0o777).toBe(0o755);
    const sha = (p: string) => new Bun.CryptoHasher("sha256").update(readFileSync(p)).digest("hex");
    expect(sha(skillFile("scripts/run.sh"))).toBe(sha(join(skillDir("sender"), "scripts", "run.sh")));
  });

  test("the same file again, in any mangled form, changes nothing", () => {
    for (const f of ["qa-agent (1).agent", "crlf.agent", "qa-agent.agent.txt", "QA.AGENT"]) {
      const r = receiver("hire", agentFile(f), "--accept-code", "--yes");
      expect(r.code).toBe(0);
      expect(r.out).toContain("already installed (same content)");
    }
  });

  test("a newer file over an edited skill asks keep or take; take backs up and replaces", async () => {
    await Bun.sleep(1100); // exportedAt has second resolution of intent: a newer file must carry a later time
    writeSkill("sender", "#!/bin/sh\necho v2\n");
    expect(sender("export", NAME, "--out", agentFile("v2.agent")).code).toBe(0);
    writeFileSync(skillFile("scripts/run.sh"), "#!/bin/sh\necho mine\n");
    const ask = receiver("hire", agentFile("v2.agent"), "--accept-code", "--yes");
    expect(ask.code).toBe(1);
    expect(ask.out).toContain("--keep");
    expect(ask.out).toContain("--take");
    expect(readFileSync(skillFile("scripts/run.sh"), "utf8")).toContain("mine");
    const take = receiver("hire", agentFile("v2.agent"), "--accept-code", "--take", "--yes");
    expect(take.code).toBe(0);
    expect(take.out).toContain("backed up");
    expect(readFileSync(skillFile("scripts/run.sh"), "utf8")).toContain("v2");
    const backups = join(home("receiver"), ".cm", "backups", "skills");
    expect(readdirSync(backups).length).toBe(1);
    expect(readFileSync(join(backups, readdirSync(backups)[0]!, "scripts", "run.sh"), "utf8")).toContain("mine");
  });

  test("an older file needs --allow-downgrade", () => {
    const refused = receiver("hire", agentFile("v1.agent"), "--accept-code", "--yes");
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("--allow-downgrade");
    expect(readFileSync(skillFile("scripts/run.sh"), "utf8")).toContain("v2");
    const ok = receiver("hire", agentFile("v1.agent"), "--accept-code", "--allow-downgrade", "--yes");
    expect(ok.code).toBe(0);
    expect(readFileSync(skillFile("scripts/run.sh"), "utf8")).toContain("hi");
  });

  test("one changed byte in a script is reported as damaged and installs nothing", () => {
    writeFileSync(agentFile("tamper.agent"), readFileSync(agentFile("v2.agent"), "utf8").replace("echo v2", "echo v3"));
    const r = receiver("hire", agentFile("tamper.agent"), "--accept-code", "--allow-downgrade", "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("damaged");
    expect(r.out).toContain("scripts/run.sh");
    expect(readFileSync(skillFile("scripts/run.sh"), "utf8")).toContain("hi");
  });

  test("a file that is not an agent file is refused with a plain message", () => {
    writeFileSync(agentFile("junk.agent"), '{"hello":1}');
    const r = receiver("hire", agentFile("junk.agent"), "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("not a claude-manager agent file");
  });

  test("same name as your own agent installs as -2; fire removes the agent and its skill folder", () => {
    expect(sender("agents", "create", "--name", "clash", "--description", "theirs", "--tools", "Read").code).toBe(0);
    expect(sender("export", "clash", "--out", agentFile("clash.agent")).code).toBe(0);
    expect(receiver("agents", "create", "--name", "clash", "--description", "mine", "--tools", "Read").code).toBe(0);
    const r = receiver("hire", agentFile("clash.agent"), "--yes");
    expect(r.code).toBe(0);
    expect(r.out).toContain("clash-2");
    expect(receiver("fire", "clash-2", "--yes").code).toBe(0);
    expect(receiver("fire", NAME, "--yes").code).toBe(0);
    expect(existsSync(join(home("receiver"), ".claude", "agents", `${NAME}.md`))).toBe(false);
    expect(existsSync(skillDir("receiver"))).toBe(false);
    expect(existsSync(join(home("receiver"), ".claude", "agents", "clash.md"))).toBe(true);
  });
});
