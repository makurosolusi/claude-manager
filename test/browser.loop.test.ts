import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readSessionRows } from "../src/browser/browser.ledger.ts";
import { callKey, countCall, LOOP_WINDOW_MS } from "../src/browser/browser.loop.ts";
import { readSession, updateSession } from "../src/browser/browser.registry.ts";
import { useCommandRig } from "./browser/command.rig";

const t = useCommandRig();
const ID = "b-abcdef12-1";
const clicks = () => t.rig.fake.clicks(ID).length;
// Pictures only: each has a page note beside it (`.png.json`).
const readdirShots = () => readdirSync(join(process.env.CLAUDE_MANAGER_HOME!, "browser", "shots")).filter((f) => f.endsWith(".png")).length;

describe("loop detector", () => {
  test("the incident: a click, then shot x4: the 4th is refused with a Next: and a deny row with reason loop", async () => {
    await t.run(["open", t.page()]);
    expect(await t.run(["click", "@e1"])).toBe(0);
    for (let i = 0; i < 3; i++) expect(await t.run(["shot"])).toBe(0);
    t.errs.length = 0;
    expect(await t.run(["shot"])).toBe(1);
    const err = t.errs.join("\n");
    expect(err).toContain("refused: `screenshot` ran 3 times and the page did not change");
    expect(err.split("\n").at(-1)).toMatch(/^Next: .*snapshot -i.*wait --text.*needs-you/);
    const rows = await readSessionRows(ID);
    const denied = rows.filter((r) => r.reason === "loop");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ verb: "screenshot", decision: "deny", result: "denied" });
    expect(readdirShots()).toBe(3); // the refused one never ran
  });

  test("identical clicks with an unchanged page are refused on the 4th; the click is not run again", async () => {
    await t.run(["open", t.page()]);
    expect(await t.run(["click", "@e1"])).toBe(0); // the first observation is a change
    for (let i = 0; i < 3; i++) expect(await t.run(["click", "@e1"])).toBe(0);
    expect(await t.run(["click", "@e1"])).toBe(1);
    expect(clicks()).toBe(4);
    expect(await t.run(["click", "@e2"])).toBe(0); // another target is another call
  });

  test("a page change resets every count", async () => {
    await t.run(["open", t.page()]);
    for (let i = 0; i < 3; i++) await t.run(["shot"]);
    expect(await t.run(["fill", "@e3", "hello there"])).toBe(0); // the tree gains a field: a change
    expect(readSession(ID)?.loop ?? null).toBeNull();
    for (let i = 0; i < 3; i++) expect(await t.run(["shot"])).toBe(0);
    expect(await t.run(["shot"])).toBe(1);
  });

  test("a different call in between does not hide the loop, and calls apart by more than the window do not count", async () => {
    await t.run(["open", t.page()]);
    for (let i = 0; i < 3; i++) {
      await t.run(["shot"]);
      await t.run(["snapshot"]);
    }
    expect(await t.run(["shot"])).toBe(1);
    expect(await t.run(["snapshot"])).toBe(1);
    const rec = readSession(ID)!;
    const key = callKey(ID, "get", ["url"]);
    expect(countCall(rec, key, 1_000)).toBe(true);
    expect(countCall(rec, key, 1_000 + LOOP_WINDOW_MS + 1)).toBe(true);
    expect(rec.loop?.n[key]).toBe(1); // a long gap starts the count again
  });

  test("the session file keeps hashes only: no argument, no typed text", async () => {
    await t.run(["open", t.page()]);
    await t.run(["fill", "@e3", "my private words"]);
    await t.run(["get", "text", "#unlikely-selector"]);
    const file = readFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "browser", "sessions", `${ID}.json`), "utf8");
    expect(file).not.toContain("private");
    expect(file).not.toContain("unlikely-selector");
  });

  test("the owner handing the page back clears the counts", async () => {
    await t.run(["open", t.page()]);
    for (let i = 0; i < 3; i++) await t.run(["shot"]);
    updateSession(ID, (s) => void (s.handBackMs = 5_000));
    expect(await t.run(["shot"])).toBe(0); // the 4th would be refused, but the owner was in between
    expect(readSession(ID)?.loop?.n).toEqual({ [callKey(ID, "screenshot", [])]: 1 });
  });
});
