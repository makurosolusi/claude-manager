import { afterEach, describe, expect, test } from "bun:test";
import { hostLabel, syncLabel } from "../src/web/components/shell.status.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";

afterEach(() => setCurrentLang("en"));

describe("header status words", () => {
  test("every state has Indonesian words", () => {
    const states = ["checking", "up", "down", "stopped", "error"] as const;
    const english = states.map((s) => hostLabel(s));
    setCurrentLang("id");
    states.forEach((s, i) => expect(hostLabel(s)).not.toBe(english[i]));
    expect(hostLabel("stopped", true)).toBe("Berhenti");
    expect([syncLabel("failed"), syncLabel("stalled", true)]).toEqual(["Sinkronisasi gagal", "Macet"]);
  });
});
