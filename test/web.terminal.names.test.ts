import { describe, expect, test } from "bun:test";
import { checkName, FRUIT_NAMES, NAME_MAX, pickName } from "../src/web/lib/terminal.names.ts";
import { createShellRegistry, type ShellPty } from "../src/server/workspace.shells.ts";

const fakePty = (): ShellPty => ({ pid: 1, onData: () => {}, onExit: () => {}, write: () => true, resize: () => {}, snapshot: () => ({ data: new Uint8Array(), cols: 80, rows: 24 }), stop: async () => {} }) as unknown as ShellPty;

describe("pickName", () => {
  test("the list has at least 30 fruits and starts with mangga", () => {
    expect(FRUIT_NAMES.length).toBeGreaterThanOrEqual(30);
    expect(FRUIT_NAMES[0]).toBe("mangga");
    expect(new Set(FRUIT_NAMES).size).toBe(FRUIT_NAMES.length);
  });
  test("first unused in list order, case-insensitive", () => {
    expect(pickName([], "id")).toBe("mangga");
    expect(pickName(["mangga", "Rambutan"], "id")).toBe("salak");
    expect(pickName(["rambutan"], "id")).toBe("mangga"); // a freed name is reused
  });
  test("when all are used it adds -2, then -3", () => {
    expect(pickName(FRUIT_NAMES, "id")).toBe("mangga-2");
    expect(pickName([...FRUIT_NAMES, "mangga-2"], "id")).toBe("rambutan-2");
    expect(pickName([...FRUIT_NAMES, ...FRUIT_NAMES.map((f) => `${f}-2`)], "id")).toBe("mangga-3");
  });
});

describe("checkName", () => {
  test("trims and accepts 1 to 40 characters", () => {
    expect(checkName("  build  ", [])).toEqual({ ok: true, name: "build" });
    expect(checkName("x".repeat(NAME_MAX), []).ok).toBe(true);
    expect(checkName("x".repeat(NAME_MAX + 1), []).ok).toBe(false);
    expect(checkName("   ", []).ok).toBe(false);
  });
  test("refuses a name another terminal has, in any letter case", () => {
    expect(checkName("Dev", ["dev"]).ok).toBe(false);
    expect(checkName("dev", ["prod"]).ok).toBe(true);
  });
});

describe("shell registry names", () => {
  test("plain shells get fruit names in order, and rename is unique per project", () => {
    const reg = createShellRegistry(() => fakePty(), () => "id");
    const a = reg.start("/p");
    const b = reg.start("/p");
    const other = reg.start("/q");
    expect([a.title, b.title, other.title]).toEqual(["mangga", "rambutan", "mangga"]);
    expect(reg.rename(b.id, "mangga")).toMatchObject({ ok: false });
    expect(reg.rename(b.id, "  build ")).toMatchObject({ ok: true, info: { title: "build" } });
    expect(reg.rename(a.id, "mangga")).toMatchObject({ ok: true }); // its own name is not a clash
    expect(reg.rename("sh-none", "x")).toBeNull();
    expect(reg.find("/p", "BUILD")?.id).toBe(b.id);
    expect(reg.find("/p", a.id)?.id).toBe(a.id);
    expect(reg.find("/q", "build")).toBeUndefined();
    expect(reg.start("/p").title).toBe("rambutan"); // freed by the rename
  });
  test("a shell started with a command keeps the command as its title", () => {
    const reg = createShellRegistry(() => fakePty(), () => "id");
    expect(reg.start("/p", { command: "npm run dev" }).title).toBe("npm run dev");
  });
});
