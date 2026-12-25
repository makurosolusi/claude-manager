import { afterEach, describe, expect, test } from "bun:test";
// The chip's markup is read from the source, the words from the component.
import { hostLabel, syncLabel } from "../src/web/components/shell.status.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";

afterEach(() => setCurrentLang("en"));

test("the chip holds its own enlarged tap area", async () => {
  // StatusChips reads the live inbox hook, so the classes are checked in the source of the chip.
  const source = await Bun.file(new URL("../src/web/components/shell.status.tsx", import.meta.url)).text();
  const classes = /<a href="#\/managers" className=\{cn\(CHIP, "([^"]*)"/.exec(source)![1]!.split(" ");
  expect(classes).toContain("relative");
  expect(classes).toContain("max-sm:after:absolute");
});

describe("header status words", () => {
  test("every state has Indonesian words", () => {
    const states = ["checking", "up", "down", "stopped", "error"] as const;
    const english = states.map((s) => hostLabel(s));
    setCurrentLang("id");
    states.forEach((s, i) => expect(hostLabel(s)).not.toBe(english[i]));
    expect(hostLabel("stopped", true)).toBe("Berhenti");
    expect([hostLabel("stopped"), hostLabel("down")]).toEqual(["Layanan latar berhenti", "Layanan latar mati"]);
    expect(english).toContain("Background service stopped");
    expect([syncLabel("failed"), syncLabel("stalled", true)]).toEqual(["Sinkronisasi gagal", "Macet"]);
  });
});
