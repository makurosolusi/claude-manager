import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { quote } from "../src/commands/hire.file.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { agentFileText, T1, T2, V1_FILES } from "./agentfile.fixture.ts";
import { cli, ownerEnv } from "./cli.capture.ts";
import { AGENT, SCRIPT } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const file = (name: string, text: string) => {
  const path = join(ctx.home, name);
  writeFileSync(path, text);
  return path;
};
const NO_CODE = { files: {} };

let restore = () => {};
afterEach(() => restore());
beforeEach(async () => {
  restore = ownerEnv();
  await cli(["install"]);
});

describe("hire <agent file>", () => {
  test("your own file with no skill installs without --yes, after the preview; one with code still waits for --accept-code", async () => {
    const path = file("shot.agent.txt", agentFileText({ ...NO_CODE }));
    const hired = await cli(["hire", path]);
    expect(hired.out).toContain("Unverified: not reviewed by any market");
    expect(hired.out).toContain("hired shot");
    expect(hired.out).not.toContain("Nothing installed");
    const coded = file("coded.agent", agentFileText({ name: "coded" }));
    const waits = await cli(["hire", coded]);
    expect(waits).toMatchObject({ code: 1 });
    expect(waits.out).toContain(`Nothing installed. To confirm, run: claude-manager hire ${coded} --accept-code --yes`);
    expect((await loadConfig()).customRoles.coded).toBeUndefined();
    expect((await loadConfig()).customRoles.shot!.origin).toMatchObject({ source: "file", ref: "agent-file:shot" });
  });

  test("an agent file named .md is recognised by its content", async () => {
    const hired = await cli(["hire", file("shot.md", agentFileText({ ...NO_CODE })), "--yes"]);
    expect(hired.out).toContain("hired shot");
  });

  test("a file with code is refused without --accept-code, and the preview lists the files", async () => {
    const path = file("shot.agent", agentFileText());
    const refused = await cli(["hire", path, "--yes"]);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("Contains code that runs on your machine: 2 files");
    expect(refused.out).toContain("scripts/shot.mjs");
    expect(refused.err).toContain("--accept-code");
    expect((await loadConfig()).customRoles.shot).toBeUndefined();
    expect((await cli(["hire", path, "--yes", "--accept-code"])).out).toContain("hired shot");
  });

  test("an agent session cannot accept code", async () => {
    const path = file("shot.agent", agentFileText());
    process.env.CLAUDECODE = "1"; // restored by ownerEnv
    const out = await cli(["hire", path, "--yes", "--accept-code"]);
    expect(out.err).toContain("Only the owner can do this");
    expect((await loadConfig()).customRoles.shot).toBeUndefined();
  });

  test("an agent session cannot accept changed code on an update", async () => {
    await cli(["hire", file("old.agent", agentFileText()), "--yes", "--accept-code"]);
    const newer = file("new.agent", agentFileText({ exportedAt: T2, files: { ...V1_FILES, "scripts/shot.mjs": SCRIPT(2) } }));
    process.env.CLAUDECODE = "1"; // restored by ownerEnv
    const out = await cli(["hire", newer, "--yes", "--accept-code"]);
    expect(out.err).toContain("Only the owner can do this");
    expect((await loadConfig()).customRoles.shot!.origin!.version).toBe(T1);
  });

  test("the same content again is a no-op with a message", async () => {
    const path = file("shot.agent", agentFileText());
    await cli(["hire", path, "--yes", "--accept-code"]);
    const again = await cli(["hire", path, "--yes", "--accept-code"]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("shot is already installed (same content)");
  });

  test("an older file needs --allow-downgrade; a newer one updates", async () => {
    const newer = file("new.agent", agentFileText({ exportedAt: T2, files: { ...V1_FILES, "scripts/shot.mjs": SCRIPT(2) } }));
    const older = file("old.agent", agentFileText({ exportedAt: T1 }));
    await cli(["hire", older, "--yes", "--accept-code"]);
    const update = await cli(["hire", newer, "--yes", "--accept-code"]);
    expect(update.out).toContain("Update \"shot\"");
    expect(update.out).toContain("updated shot");
    const refused = await cli(["hire", older, "--yes", "--accept-code"]);
    expect(refused.out).toContain("This file is older than your copy");
    expect(refused.err).toContain("--allow-downgrade");
    const noFlag = await cli(["hire", older]);
    expect(noFlag.out).toContain("--allow-downgrade");
    const forced = await cli(["hire", older, "--yes", "--accept-code", "--allow-downgrade"]);
    expect(forced.out).toContain("updated shot");
  });

  test("--as renames, and a missing file or a bad file is a clear error", async () => {
    const path = file("shot.agent", agentFileText({ ...NO_CODE }));
    const hired = await cli(["hire", path, "--as", "my-shot", "--yes"]);
    expect(hired.out).toContain("hired my-shot");
    expect((await loadConfig()).customRoles["my-shot"]).toBeDefined();
    expect((await cli(["hire", join(ctx.home, "nope.agent"), "--yes"])).err).toContain("file not found");
    expect((await cli(["hire", file("junk.agent", "{}"), "--yes"])).code).toBe(1);
  });

  describe("interactive", () => {
    const answers: string[] = [];
    const asked: string[] = [];
    // defineProperty: another test file may have left a read-only own `isTTY` behind.
    const tty = (on: boolean) => {
      for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, "isTTY", { value: on, configurable: true, writable: true });
    };
    const saved = { prompt: globalThis.prompt, stdin: process.stdin.isTTY, stdout: process.stdout.isTTY };
    beforeEach(() => {
      answers.length = 0;
      asked.length = 0;
      tty(true);
      globalThis.prompt = ((q: string) => (asked.push(q), answers.shift() ?? "n")) as typeof prompt;
    });
    afterEach(() => {
      globalThis.prompt = saved.prompt;
      Object.defineProperty(process.stdin, "isTTY", { value: saved.stdin, configurable: true, writable: true });
      Object.defineProperty(process.stdout, "isTTY", { value: saved.stdout, configurable: true, writable: true });
    });

    async function editedCopy() {
      await cli(["hire", file("old.agent", agentFileText({ ...NO_CODE, exportedAt: T1 })), "--yes"]);
      const c = await loadConfig();
      c.customRoles.shot!.prompt = "My own prompt.";
      await saveConfig(c);
      return file("new.agent", agentFileText({ ...NO_CODE, exportedAt: T2, agent: AGENT().replace("take screenshots", "take better screenshots") }));
    }

    test("an edited copy without --keep/--take is asked keep or take, not failed in the build", async () => {
      const newer = await editedCopy();
      answers.push("y"); // no general question for your own file; keep mine
      const kept = await cli(["hire", newer]);
      expect(kept.code).toBe(0);
      expect(asked.some((q) => q.includes("Keep your edits?"))).toBe(true);
      expect((await loadConfig()).customRoles.shot!.prompt).toBe("My own prompt.");
    });

    test("answering no to keep takes the file's text and backs the copy up", async () => {
      const newer = await editedCopy();
      answers.push("n");
      const took = await cli(["hire", newer]);
      expect(took.out).toContain("your copy was backed up");
      expect((await loadConfig()).customRoles.shot!.prompt).not.toBe("My own prompt.");
    });
  });
});

test("the printed confirm command keeps a Windows path's single backslashes and quotes only what needs it", () => {
  expect(quote("C:\\Users\\me\\shot.agent", "win32")).toBe("C:\\Users\\me\\shot.agent");
  expect(quote("C:\\Users\\my name\\shot.agent", "win32")).toBe('"C:\\Users\\my name\\shot.agent"');
  expect(quote("/home/me/shot.agent", "linux")).toBe("/home/me/shot.agent");
  expect(quote("/home/my name/shot.agent", "linux")).toBe('"/home/my name/shot.agent"');
  expect(quote("a\\b", "linux")).toBe('"a\\\\b"'); // a backslash is an escape in POSIX shells: quoted and doubled
});
