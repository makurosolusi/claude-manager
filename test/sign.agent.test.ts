import { expect } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SIGN_SCRIPT, signAgentPlist } from "../src/install/sign.agent.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const PASSWORD = "0123456789abcdef0123456789abcdef0123456789abcdef"; // test-only
const KC = "/k dir/local-signing.keychain-db"; // a space: the search list must survive it

/**
 * Runs SIGN_SCRIPT as the agent would, with its full `security` and `codesign` paths swapped for fakes that log their
 * argv (and security's stdin) and keep the search list in a file; `codesignExit` is what codesign returns. Programs of
 * the same names planted first on PATH log "planted" and must never run.
 */
async function runScript(codesignExit: number, listed: string[]) {
  const bin = join(ctx.home, "bin");
  const log = join(ctx.home, "calls.log");
  const listFile = join(ctx.home, "list");
  mkdirSync(bin, { recursive: true });
  writeFileSync(listFile, listed.map((k) => `    "${k}"\n`).join(""));
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\nprintf '%s|' ${name} "$@" >> "${log}"; echo >> "${log}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const planted = join(ctx.home, "planted");
  mkdirSync(planted, { recursive: true });
  for (const name of ["security", "codesign"]) writeFileSync(join(planted, name), `#!/bin/bash\necho planted >> "${log}"\nexit 1\n`, { mode: 0o755 });
  fake("security", [
    `if [ "$1" = "-i" ]; then cat >> "${log}"; exit 0; fi`,
    `if [ "$1" = list-keychains ] && [ "$3" = -s ]; then shift 3; : > "${listFile}"; for k in "$@"; do printf '    "%s"\\n' "$k" >> "${listFile}"; done; exit 0; fi`,
    `cat "${listFile}"`,
  ].join("\n"));
  fake("codesign", `exit ${codesignExit}`);
  const script = join(ctx.home, "sign.sh");
  const result = join(ctx.home, "result");
  writeFileSync(script, SIGN_SCRIPT.replaceAll("/usr/bin/security", `"${join(bin, "security")}"`).replaceAll("/usr/bin/codesign", `"${join(bin, "codesign")}"`));
  const p = Bun.spawn(["/bin/bash", script, KC, "SHA1", "com.example.id", "/b/cm", result], {
    stdin: Buffer.from(`${PASSWORD}\n`), stdout: "pipe", stderr: "pipe", env: { PATH: `${planted}:/usr/bin:/bin` },
  });
  await p.exited;
  const calls = readFileSync(log, "utf8");
  expect(calls).not.toContain("planted");
  return { code: readFileSync(result, "utf8").trim(), calls, argv: calls.split("\n").filter((l) => /^(security|codesign)\|/.test(l)), list: readFileSync(listFile, "utf8") };
}

const posix = posixOnly("bash and executable fake tools");

posix.test("the agent script unlocks, adds the keychain for the codesign call only, and keeps the password off every command line", async () => {
  const before = `    "/Users/x/Library/Keychains/login.keychain-db"\n`;
  const r = await runScript(0, ["/Users/x/Library/Keychains/login.keychain-db"]);
  expect(r.code).toBe("0");
  expect(r.calls).toContain(`unlock-keychain -p ${PASSWORD} "${KC}"`); // on security -i's stdin
  expect(r.argv.some((l) => l.includes(PASSWORD))).toBe(false);
  expect(r.argv).toContain(`security|list-keychains|-d|user|-s|/Users/x/Library/Keychains/login.keychain-db|${KC}|`);
  expect(r.argv).toContain(`codesign|--force|--keychain|${KC}|--sign|SHA1|--identifier|com.example.id|/b/cm|`);
  expect(r.list).toBe(before);
});

posix.test("a failing codesign reports its exit code and still restores the search list", async () => {
  const r = await runScript(1, ["/a.keychain-db"]);
  expect(r.code).toBe("1");
  expect(r.list).toBe(`    "/a.keychain-db"\n`);
});

posix.test("a keychain already on the search list stays there", async () => {
  const r = await runScript(0, ["/a.keychain-db", KC]);
  expect(r.code).toBe("0");
  expect(r.argv.filter((l) => l.includes("-s|"))).toEqual([]);
  expect(r.list).toBe(`    "/a.keychain-db"\n    "${KC}"\n`);
});

posix.test("the plist escapes its strings and loads only in the Aqua session", () => {
  const p = signAgentPlist("dev.claude-manager.sign.ab", ["/bin/bash", "/a&b/<s>"], "/in", "/log");
  expect(p).toContain("<string>/a&amp;b/&lt;s&gt;</string>");
  expect(p).toContain("<key>LimitLoadToSessionType</key><string>Aqua</string>");
  expect(p).toContain("<key>StandardInPath</key><string>/in</string>");
  expect(p).toContain("<key>ProcessType</key><string>Interactive</string>"); // an install waits on it
  expect(p).not.toContain("KeepAlive");
});
