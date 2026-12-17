import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { batchCall, mask, MASK, parseTyping, splitSecretFlags } from "../src/browser/browser.secret.ts";
import { launchEnv } from "../src/browser/browser.launch.ts";
import { takeSecret } from "../src/commands/browser.command.io.ts";
import { parseVerb } from "../src/browser/browser.verb.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

const SECRET = "Dummy-Pw-7391!"; // test-only
const PLAIN = "plain-text-4821"; // test-only

describe("secret flags and typing parse", () => {
  test("splitSecretFlags takes our flags out and rejects a value-looking misuse", () => {
    expect(splitSecretFlags(["fill", "@e3", "--secret-env", "PW"])).toEqual({ args: ["fill", "@e3"], source: { env: "PW" } });
    expect(splitSecretFlags(["fill", "@e3", "--secret-env=PW"]).source).toEqual({ env: "PW" });
    expect(splitSecretFlags(["fill", "@e3", "--secret-stdin"]).source).toEqual({ stdin: true });
    expect(splitSecretFlags(["fill", "@e3", "hello"]).source).toBeNull();
    expect(() => splitSecretFlags(["fill", "@e3", "--secret-env", "not a name"])).toThrow(/NAME/);
    expect(() => splitSecretFlags(["fill", "@e3", "--secret-env", "A", "--secret-stdin"])).toThrow(/either/);
  });

  test("batchCall keeps the text on stdin only, after the selector", () => {
    const t = parseTyping(parseVerb(["--json", "type", "--clear", "@e3", "--", "-x", "y"]))!;
    const call = batchCall("b-1", t);
    expect(call.argv).toEqual(["--session", "b-1", "--json", "batch", "--bail"]);
    expect(JSON.parse(call.stdin)).toEqual([["type", "@e3", "--clear", "--", "-x", "y"]]);
    expect(call.argv.join(" ")).not.toContain("-x");
  });

  test("flags work before, between or after the text and with a secret; the selector always comes first", () => {
    const want = [["type", "@e3", "--delay", "5", "--clear", "--", "hi"]];
    for (const argv of [
      ["type", "--clear", "--delay", "5", "@e3", "hi"], ["type", "@e3", "--clear", "--delay", "5", "hi"],
      ["type", "@e3", "hi", "--clear", "--delay", "5"], ["type", "--delay", "5", "@e3", "--clear", "--", "hi"],
    ]) {
      const sorted = JSON.parse(batchCall("b-1", parseTyping(parseVerb(argv))!).stdin)[0] as string[];
      expect(sorted.slice(0, 2)).toEqual(["type", "@e3"]);
      expect(sorted.slice(-2)).toEqual(["--", "hi"]);
      expect(new Set(sorted.slice(2, -2))).toEqual(new Set(want[0]!.slice(2, -2)));
    }
    const sec = parseTyping(parseVerb(["fill", "@e3", "--clear"]), SECRET)!;
    expect(JSON.parse(batchCall("b-1", sec).stdin)).toEqual([["fill", "@e3", "--clear", "--", SECRET]]);
  });

  test("takeSecret drops the variable from the process env, so launchEnv cannot pass it on", async () => {
    process.env.CM_TEST_SECRET_PW = SECRET;
    try {
      const r = await takeSecret(["fill", "@e3", "--secret-env", "CM_TEST_SECRET_PW"], {});
      expect(r.secret).toBe(SECRET);
      expect(process.env.CM_TEST_SECRET_PW).toBeUndefined();
      expect(Object.values(launchEnv())).not.toContain(SECRET);
    } finally {
      delete process.env.CM_TEST_SECRET_PW;
    }
  });

  test("parseTyping is null for other verbs and for a missing text; refuses a secret plus text", () => {
    expect(parseTyping(parseVerb(["click", "@e1"]))).toBeNull();
    expect(parseTyping(parseVerb(["fill", "@e1"]))).toBeNull();
    expect(() => parseTyping(parseVerb(["fill", "@e1", "x"]), SECRET)).toThrow(/Leave the text out/);
    expect(parseTyping(parseVerb(["fill", "@e1"]), SECRET)?.text).toEqual([SECRET]);
  });

  test("mask hides plain and JSON-escaped forms", () => {
    expect(mask(`a ${SECRET} b "${JSON.stringify(`q"${SECRET}`).slice(1, -1)}"`, [`q"${SECRET}`, SECRET])).toBe(`a ${MASK} b "${MASK}"`);
  });
});

describe("a secret never leaves the process in the clear", () => {
  let rig: Rig;
  let site: PageServer;
  let said: string[];
  let argvSeen: string[][];
  let stdinSeen: string[];
  let fieldType = "text";
  beforeEach(async () => {
    rig = makeRig();
    site = await start();
    said = [];
    argvSeen = [];
    stdinSeen = [];
    fieldType = "text";
  });
  afterEach(async () => {
    await site.stop();
    rig.stop();
  });

  const io = (over: Partial<BrowserIo> = {}): BrowserIo => ({ deps: rig.deps, caller: caller(), out: (t) => void said.push(t), err: (t) => void said.push(t), ...over });
  /** Wraps the fake CLI: fill/type go through `batch` on stdin, whose reply echoes the text like a noisy page would. */
  const spy = (exit = 1) => {
    const real = rig.deps.run;
    rig.deps.run = async (argv, stdin) => {
      argvSeen.push(argv);
      if (stdin !== undefined) {
        stdinSeen.push(stdin);
        const words = (JSON.parse(stdin) as string[][])[0]!.slice(3).join(" ");
        return { code: exit, out: `filled ${words}`, err: `x: could not set ${JSON.stringify(words).slice(1, -1)}` };
      }
      if (argv.includes("attr")) return { code: 0, out: `${fieldType}\n`, err: "" };
      return real(argv);
    };
  };
  const filesText = (dir: string): string =>
    readdirSync(dir).map((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? filesText(p) : readFileSync(p, "utf8");
    }).join("\n");

  test("--secret-env: absent from audit, session files, CLI output and every argv; the batch stdin has it", async () => {
    expect(await runBrowser(["open", `${site.url}/login`], io())).toBe(0);
    spy();
    const code = await runBrowser(["fill", "@e2", "--secret-env", "PW"], io({ env: { PW: SECRET } }));
    expect(code).toBe(1);
    expect(stdinSeen).toHaveLength(1);
    expect(stdinSeen[0]).toContain(SECRET);
    expect(argvSeen.flat().join("\n")).not.toContain(SECRET);
    expect(said.join("\n")).toContain(MASK);
    expect(said.join("\n")).not.toContain(SECRET);
    const all = filesText(rig.home);
    expect(all).not.toContain(SECRET);
    expect(all).toContain("fill"); // the audit line is there, without the text
    // A failed verb is audited by its exit code, never by program output (browser.session.ts execVerb).
    expect(all).toContain("exit-1");
  });

  test("--secret-env that succeeds: the audit line is marked `secret` and the value is nowhere in the files", async () => {
    expect(await runBrowser(["open", `${site.url}/login`], io())).toBe(0);
    spy(0);
    expect(await runBrowser(["fill", "@e2", "--secret-env", "PW"], io({ env: { PW: SECRET } }))).toBe(0);
    const all = filesText(rig.home);
    expect(all).not.toContain(SECRET);
    expect(all).toContain("secret");
    expect(all).not.toContain("exit-1");
  });

  test("--secret-stdin reads the value from stdin", async () => {
    await runBrowser(["open", `${site.url}/login`], io());
    spy();
    await runBrowser(["type", "@e2", "--secret-stdin"], io({ readStdin: async () => `${SECRET}\n` }));
    expect(JSON.parse(stdinSeen[0]!)).toEqual([["type", "@e2", "--", SECRET]]);
    expect(said.join("\n")).not.toContain(SECRET);
    expect(argvSeen.flat().join("\n")).not.toContain(SECRET);
  });

  test("a missing variable or empty stdin is an error that names no value", async () => {
    await runBrowser(["open", `${site.url}/login`], io());
    await expect(runBrowser(["fill", "@e2", "--secret-env", "PW"], io({ env: {} }))).rejects.toThrow(/PW.*not set/);
    await expect(runBrowser(["fill", "@e2", "--secret-stdin"], io({ readStdin: async () => "\n" }))).rejects.toThrow(/nothing was piped/);
    await expect(runBrowser(["click", "@e2", "--secret-env", "PW"], io({ env: { PW: SECRET } }))).rejects.toThrow(/fill and type only/);
  });

  test("plain fill on a password field: off argv, masked, warned; audit has no text", async () => {
    await runBrowser(["open", `${site.url}/login`], io());
    spy();
    fieldType = "password";
    await runBrowser(["fill", "@e2", "zq9"], io());
    const out = said.join("\n");
    expect(argvSeen.flat().join("\n")).not.toContain("zq9");
    expect(out).toContain("password field");
    expect(out).toContain("--secret-env");
    expect(out).not.toContain("zq9");
    expect(filesText(rig.home)).not.toContain("zq9");
  });

  test("plain fill on a text field: text of 4+ characters is masked in what we print, not 3 or fewer", async () => {
    await runBrowser(["open", `${site.url}/login`], io());
    spy();
    await runBrowser(["fill", "@e1", PLAIN], io());
    expect(said.join("\n")).not.toContain(PLAIN);
    expect(argvSeen.flat().join("\n")).not.toContain(PLAIN);
    expect(said.join("\n")).not.toContain("password field");
  });
});
