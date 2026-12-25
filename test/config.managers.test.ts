import { expect, test } from "bun:test";
import { FIXED_KEYS, MANAGERS_DEFAULTS, MANAGERS_RANGES, managersSettings } from "../src/config/config.managers.ts";
import { autoMaxManagers } from "../src/config/config.managers.limits.ts";
import { parseConfig } from "../src/config/config.store.ts";

const get = (o: object, key: string) => (o as Record<string, unknown>)[key];
const run =(over: Record<string, unknown>) => managersSettings(over as never);

test("empty config yields the spec defaults and no warnings", () => {
  const { settings, warnings } = run({});
  expect(settings).toEqual(MANAGERS_DEFAULTS);
  expect(warnings).toEqual([]);
  expect(settings.hostMaxManagers).toBe(autoMaxManagers());
  expect(settings.notifyCommand).toBeNull();
  expect(settings.allowedHosts).not.toBe(MANAGERS_DEFAULTS.allowedHosts); // no shared mutable default
});

test("valid values pass through", () => {
  const over = {
    hostMaxManagers: 8, brainMirrorToAutoMemory: false, dashboardHost: "0.0.0.0",
    allowedHosts: ["phone.tail:5757"], allowedOrigins: ["https://x.example"], notifyCommand: ["ntfy", "pub"], terminalInput: "paired" as const, autopilot: false,
    soundConfirm: "system:Glass", soundTurnEnd: "custom:end.mp3", soundAllDone: null, soundReport: "system:Glass", soundVolume: 0.3, ownerLanguage: "id", ownerAddress: "Bu", ownerName: "Sari", managerApprovals: false, managerApprovalGraceMin: 5,
  };
  const { settings, warnings } = run(over);
  expect(settings).toEqual({ ...MANAGERS_DEFAULTS, ...over });
  expect(warnings).toEqual([]);
});

for (const [key, [min, max]] of Object.entries(MANAGERS_RANGES) as [string, [number, number]][]) {
  test(`${key}: clamps out-of-range, defaults non-integers, warns naming the key`, () => {
    const lo = run({ [key]: min - 1 });
    expect(get(lo.settings, key)).toBe(min);
    expect(lo.warnings[0]).toContain(key);
    const hi = run({ [key]: max + 1 });
    expect(get(hi.settings, key)).toBe(max);
    for (const v of ["3", 1.5, NaN, null]) {
      const r = run({ [key]: v });
      expect(get(r.settings, key)).toBe(get(MANAGERS_DEFAULTS, key));
      expect(r.warnings[0]).toContain(key);
    }
  });
}

test("hostMaxManagers is 1-16 per spec", () => {
  expect(run({ hostMaxManagers: 0 }).settings.hostMaxManagers).toBe(1);
  expect(run({ hostMaxManagers: 99 }).settings.hostMaxManagers).toBe(16);
});

test("the fixed timing keys of an old config load without a warning and are ignored", () => {
  const old = Object.fromEntries(FIXED_KEYS.map((k) => [k, 7]));
  const r = run({ ...old, archiveEmptySessions: false });
  expect(r.warnings).toEqual([]);
  expect(r.settings).toEqual(MANAGERS_DEFAULTS);
  expect(Object.keys(parseConfig(JSON.stringify(old), "config.json"))).toEqual(expect.not.arrayContaining([...FIXED_KEYS]));
});

test("autoMaxManagers: half the cores (2 to 8), one manager per 2 GB of RAM, never below 1", () => {
  const GB = 1024 ** 3;
  expect([autoMaxManagers(1, 64 * GB), autoMaxManagers(8, 64 * GB), autoMaxManagers(64, 64 * GB)]).toEqual([2, 4, 8]);
  expect([autoMaxManagers(16, 8 * GB), autoMaxManagers(16, 1 * GB)]).toEqual([4, 1]);
});

test("boolean and string keys fall back with a warning", () => {
  const r = run({ brainMirrorToAutoMemory: "yes", dashboardHost: "  " });
  expect(r.settings.brainMirrorToAutoMemory).toBe(true);
  expect(r.settings.dashboardHost).toBe("127.0.0.1");
  expect(r.warnings.map((w) => w.split(":")[0]).sort()).toEqual(["brainMirrorToAutoMemory", "dashboardHost"]);
});

test("drive: on by default, a boolean, else a warning and on", () => {
  expect(run({}).settings.drive).toBe(true);
  expect(run({ drive: false }).settings.drive).toBe(false);
  const bad = run({ drive: "no" });
  expect(bad.settings.drive).toBe(true);
  expect(bad.warnings[0]).toContain("drive");
});

test("allowedHosts: more than 16, non-array or non-string entries are rejected", () => {
  expect(run({ allowedHosts: Array.from({ length: 17 }, (_, i) => `h${i}`) }).settings.allowedHosts).toEqual([]);
  expect(run({ allowedHosts: "a" }).warnings[0]).toContain("allowedHosts");
  expect(run({ allowedHosts: ["a", 1] }).warnings[0]).toContain("allowedHosts");
  expect(run({ allowedHosts: Array.from({ length: 16 }, (_, i) => `h${i}`) }).warnings).toEqual([]);
});

test("allowedOrigins must be http(s) origins", () => {
  const r = run({ allowedOrigins: ["ftp://x"] });
  expect(r.settings.allowedOrigins).toEqual([]);
  expect(r.warnings[0]).toContain("allowedOrigins");
});

test("notifyCommand rejects strings, non-string arrays and empty arrays", () => {
  for (const v of ["ntfy pub", [1, 2], ["ok", 2], [], [""], {}]) {
    const r = run({ notifyCommand: v });
    expect(r.settings.notifyCommand).toBeNull();
    expect(r.warnings[0]).toContain("notifyCommand");
  }
  expect(run({ notifyCommand: null })).toEqual({ settings: MANAGERS_DEFAULTS, warnings: [] });
});

test("terminalInput defaults to loopback; a bad value warns and keeps loopback", () => {
  expect(run({}).settings.terminalInput).toBe("loopback");
  for (const v of ["everyone", true, null, ["paired"]]) {
    const r = run({ terminalInput: v });
    expect(r.settings.terminalInput).toBe("loopback");
    expect(r.warnings).toEqual(['terminalInput: must be "loopback" or "paired"; using "loopback"']);
  }
});

test("never throws on hostile input", () => {
  expect(() => run({ hostMaxManagers: {}, allowedHosts: null, allowedOrigins: 5, notifyCommand: 7 })).not.toThrow();
});

test("a config round-trip keeps the managers keys and drops unknown ones", () => {
  const keys = { hostMaxManagers: 2, notifyCommand: ["a", "b"], allowedHosts: ["h"], brainMirrorToAutoMemory: false };
  const cfg = parseConfig(JSON.stringify({ ...keys, bogus: 1 }), "config.json");
  expect(cfg).toMatchObject(keys);
  expect("bogus" in cfg).toBe(false);
  expect(managersSettings(parseConfig(JSON.stringify(cfg), "config.json")).settings.hostMaxManagers).toBe(2);
  expect("hostMaxManagers" in parseConfig("{}", "config.json")).toBe(false);
});

test("managerApprovals: on by default, a boolean, else a warning and on", () => {
  expect(run({}).settings.managerApprovals).toBe(true);
  expect(run({ managerApprovals: false }).settings.managerApprovals).toBe(false);
  const r = run({ managerApprovals: "off" });
  expect(r.settings.managerApprovals).toBe(true);
  expect(r.warnings[0]).toContain("managerApprovals");
});

test("managerApprovalGraceMin: 2 by default, a custom 1-10 value passes, out of range is clamped with a warning", () => {
  expect(run({}).settings.managerApprovalGraceMin).toBe(2);
  expect(run({ managerApprovalGraceMin: 7 }).settings.managerApprovalGraceMin).toBe(7);
  for (const v of [0, 11, 1.5, "3"]) {
    const r = run({ managerApprovalGraceMin: v });
    expect(r.settings.managerApprovalGraceMin).toBe(v === 0 ? 1 : v === 11 ? 10 : 2);
    expect(r.warnings[0]).toContain("managerApprovalGraceMin");
  }
});
