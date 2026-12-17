import { describe, expect, test } from "bun:test";
import { nextHint, withNext } from "../src/browser/browser.hints.ts";
import { useCommandRig } from "./browser/command.rig";

const t = useCommandRig();
const lastLine = (s: string) => s.trimEnd().split("\n").at(-1)!;

describe("Next: hints", () => {
  test.each([
    ["Timeout 10000ms exceeded.", /snapshot -i.*needs-you/],
    ["strict mode violation: 3 elements", /one @e ref/],
    ["element is not visible", /close or scroll/],
    ["Element not found", /fresh refs/],
    ["not a URL: \"x\"", /full http\(s\) address/],
    ["no browser session b-x-1", /browser list/],
    ["something nobody expected", /snapshot -i.*ask the owner/],
  ])("%s", (text, next) => {
    expect(nextHint(text)).toMatch(next);
    expect(lastLine(withNext(text))).toMatch(/^Next: /);
  });

  test("a text that has a Next: line already is left alone", () => {
    const text = "refused.\nNext: do this";
    expect(withNext(text)).toBe(text);
  });

  test("a failed verb prints its error and ends with Next:", async () => {
    await t.run(["open", t.page()]);
    t.errs.length = 0;
    expect(await t.run(["get", "bogus"])).toBe(1);
    expect(lastLine(t.errs.join("\n"))).toMatch(/^Next: /);
  });

  test("an error thrown by the command ends with Next:", async () => {
    for (const args of [["snapshot"], ["open", "file:///etc/passwd"], ["close", "nonsense"], ["shot", "extra"]]) {
      const e = await t.run(args).then(() => null, (x: Error) => x);
      expect(e).not.toBeNull();
      expect(lastLine(e!.message)).toMatch(/^Next: /);
    }
  });

  test("a secret variable that is not set says what to do", async () => {
    await t.run(["open", t.page()]);
    const e = await t.run(["fill", "@e3", "--secret-env", "NOPE"], { env: {} }).then(() => null, (x: Error) => x);
    expect(lastLine(e!.message)).toMatch(/^Next: /);
  });
});
