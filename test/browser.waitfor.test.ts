import { describe, expect, test } from "bun:test";
import { useCommandRig } from "./browser/command.rig";

const t = useCommandRig();
const waitCalls = () => t.rig.fake.calls().filter((c) => c.argv.includes("wait"));

describe("browser wait for the page", () => {
  test("--text: prints what matched, the page line and the change", async () => {
    await t.run(["open", t.page()]);
    t.said.length = 0;
    expect(await t.run(["wait", "--text", "Not signed in"])).toBe(0);
    const out = t.said.join("\n");
    expect(out).toMatch(/^✓ text "Not signed in" appeared after [\d.]+ s/);
    expect(out).toContain('page: ');
    expect(out).toContain("Not signed in"); // the observation tree
    expect(waitCalls()[0]!.argv).toEqual(expect.arrayContaining(["--text", "Not signed in", "--timeout", "10000", "--observe"]));
  });

  test("--selector with --state, --url and --idle map to agent-browser's own wait", async () => {
    await t.run(["open", t.page()]);
    expect(await t.run(["wait", "--selector", "#go", "--state", "hidden", "--timeout", "5"])).toBe(0);
    expect(t.said.at(-1)).toContain('"#go" is hidden');
    expect(await t.run(["wait", "--url", "**/account"])).toBe(0);
    expect(t.said.at(-1)).toContain("url matched");
    expect(await t.run(["wait", "--idle"])).toBe(0);
    expect(t.said.at(-1)).toContain("network went idle");
    const argvs = waitCalls().map((c) => c.argv.slice(c.argv.indexOf("wait")));
    expect(argvs[0]).toEqual(["wait", "#go", "--state", "hidden", "--timeout", "5000", "--observe"]);
    expect(argvs[1]).toEqual(["wait", "--url", "**/account", "--timeout", "10000", "--observe"]);
    expect(argvs[2]).toEqual(["wait", "--load", "networkidle", "--timeout", "10000", "--observe"]);
  });

  test("a timeout exits 1 with the page line and a Next: step", async () => {
    await t.run(["open", t.page()]);
    t.errs.length = 0;
    expect(await t.run(["wait", "--text", "Saved", "--timeout", "1"])).toBe(1);
    const err = t.errs.join("\n");
    expect(err).toContain('✗ text "Saved" did not appear within 1 s. page: ');
    expect(err.split("\n").at(-1)).toMatch(/^Next: .*snapshot -i/);
  });

  test("a selector that never appears says so", async () => {
    await t.run(["open", t.page()]);
    expect(await t.run(["wait", "--selector", "#missing", "--timeout", "1"])).toBe(1);
    expect(t.errs.join("\n")).toContain('"#missing" did not become visible within 1 s');
  });

  test("usage errors: two conditions, none, --state alone, a bad state and a bad timeout all end with Next:", async () => {
    await t.run(["open", t.page()]);
    const bad = [
      [["wait", "--text", "a", "--url", "b"], /one condition only/],
      [["wait", "--timeout", "5"], /say what to wait for/],
      [["wait", "--text", "a", "--state", "hidden"], /--state goes with --selector/],
      [["wait", "--selector", "#a", "--state", "gone"], /--state is one of/],
      [["wait", "--text", "a", "--timeout", "0"], /--timeout is a number of seconds/],
      [["wait", "--text", "a", "--timeout", "61"], /--timeout is a number of seconds/],
      [["wait", "--text", "a", "--timeout", "soon"], /--timeout is a number of seconds/],
      [["wait", "--text", "a", "extra"], /unexpected "extra"/],
    ] as const;
    for (const [args, why] of bad) {
      const e = await t.run([...args]).then(() => null, (x: Error) => x);
      expect(e?.message).toMatch(why);
      expect(e?.message.split("\n").at(-1)).toMatch(/^Next: /);
    }
    expect(waitCalls()).toHaveLength(0);
  });

  test("bare wait still waits for the owner and takes no condition", async () => {
    await t.run(["open", t.page()]);
    t.said.length = 0;
    expect(await t.run(["wait"])).toBe(0);
    expect(t.said[0]).toContain("handed b-abcdef12-1 back");
    expect(waitCalls()).toHaveLength(0);
  });
});
