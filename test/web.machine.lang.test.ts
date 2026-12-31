import { afterEach, describe, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { fmtIdle } from "../src/machine/apps.score.ts";
import { IDLE_UNITS, PROC_REASONS, PROTECT_REASONS, suggestReason, zombieReason } from "../src/machine/reasons.ts";
import type { ProcRow } from "../src/server/machine.types.ts";
import { fmtBytes, fmtMb } from "../src/web/lib/machine.ts";
import { groupProcs } from "../src/web/lib/machine.text.ts";
import { MACHINE_SAY, reasonText, suggestText } from "../src/web/lib/machine.words.ts";

const reasons = () => [...Object.values(PROC_REASONS), ...Object.values(PROTECT_REASONS), zombieReason(42)];

describe("Machine page in Indonesian", () => {
  afterEach(() => setCurrentLang("en"));

  test("every reason on the server's list has a translation", () => {
    setCurrentLang("id");
    expect(reasons().filter((r) => !reasonText(r) || reasonText(r) === r)).toEqual([]);
    expect(reasonText(zombieReason(42))).toContain("pid 42");
  });

  test("English and unknown text stay as the server sent them", () => {
    expect(reasons().map(reasonText)).toEqual(reasons());
    setCurrentLang("id");
    expect(reasonText("something else")).toBe("something else");
  });

  test("process rows and protected apps carry the translated reason", () => {
    setCurrentLang("id");
    const row = { pid: 1, cls: "mcp", why: PROC_REASONS.mcp, killable: false } as ProcRow;
    expect(groupProcs([row]).cm[0]!.why).toBe("server MCP dari claude yang sedang berjalan");
    expect(MACHINE_SAY().protectedBy(PROTECT_REASONS.background)).toBe("Dilindungi: aplikasi menu bar atau latar belakang.");
  });

  test("why an app is suggested for closing is translated, in every unit of idle time", () => {
    const idle = [45, 180, 2880].map(fmtIdle);
    expect(idle.map((i) => i.split(" ")[1])).toEqual(Object.values(IDLE_UNITS));
    const why = idle.map((i) => suggestReason("Xcode · beta", "2.0 GB", i));
    expect(why.map(suggestText)).toEqual(why);
    setCurrentLang("id");
    expect(why.map(suggestText)).toEqual(["45 mnt", "3 jam", "2 hari"].map((i) => `Xcode · beta · 2,0 GB · tidak dipakai selama ${i}`));
    expect(suggestText("something else")).toBe("something else");
  });

  test("sizes and CPU use a decimal comma", () => {
    setCurrentLang("id");
    expect([fmtMb(1536), fmtBytes(1536), MACHINE_SAY().appLine(2, "1.5")]).toEqual(["1,5 GB", "1,5 KB", "2 process · 1,5% CPU"]);
  });
});
