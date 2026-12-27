import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HELD_EXIT } from "../src/browser/browser.gate.ts";
import { maskRemembered, rememberSecrets } from "../src/browser/browser.mask.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { MASK } from "../src/browser/browser.secret.ts";
import { gateRoute } from "../src/server/browser.gate.ts";
import { useCommandRig } from "./browser/command.rig";
import { caller } from "./browser/session.deps";

const t = useCommandRig();
const ID = "b-abcdef12-1";
const SECRET = "zx-Quartz-7781-vault"; // test-only
const homeFiles = () => readdirSync(process.env.CLAUDE_MANAGER_HOME!, { recursive: true }).map(String).map((f) => join(process.env.CLAUDE_MANAGER_HOME!, f)).filter((f) => !f.endsWith("/") && /\.(json|jsonl|txt|lock)$/.test(f));
const everythingOnDisk = () => homeFiles().map((f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } }).join("\n");

describe("secrets stay masked for the whole session", () => {
  test("a secret into a plain textbox, then a click, then a snapshot: never in the output or on disk", async () => {
    await t.run(["open", t.page()]);
    expect(await t.run(["fill", "@e3", "--secret-env", "PW"], { env: { PW: SECRET } })).toBe(0);
    expect(await t.run(["click", "@e9"])).toBe(0);
    expect(await t.run(["snapshot"])).toBe(0);
    expect(await t.run(["get", "value", "@e3"])).toBe(0);
    expect(await t.run(["get", "text", "#x"])).toBe(0);
    const shown = [...t.said, ...t.errs].join("\n");
    expect(shown).not.toContain(SECRET);
    expect(shown).toContain(`textbox [ref=e3]: ${MASK}`); // the tree still shows that the field holds something
    expect(everythingOnDisk()).not.toContain(SECRET);
  });

  test("the session file holds a salted hash and a length, not the value or its pieces", async () => {
    await t.run(["open", t.page()]);
    await t.run(["fill", "@e3", "--secret-env", "PW"], { env: { PW: SECRET } });
    const vault = readSession(ID)!.secrets!;
    expect(vault.items).toEqual([{ len: SECRET.length, h: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    expect(JSON.stringify(vault)).not.toMatch(/Quartz|7781|vault/);
  });

  test("typed into a password field as plain text: masked later too, and warned about", async () => {
    await t.run(["open", t.page()]);
    // Plain typing into a password field waits for the owner's yes (T-857, browser.gate.ts); he says yes, the same fill runs.
    expect(await t.run(["fill", "@pw1", "plain-typed-pass"])).toBe(HELD_EXIT);
    expect((await gateRoute(ID, { allow: true }, "127.0.0.1:4567", caller(), Date.now())).status).toBe(200);
    expect(await t.run(["fill", "@pw1", "plain-typed-pass"])).toBe(0);
    expect(t.errs.join("\n")).toContain("is a password field");
    await t.run(["click", "@e9"]);
    await t.run(["snapshot"]);
    expect([...t.said, ...t.errs].join("\n")).not.toContain("plain-typed-pass");
    expect(everythingOnDisk()).not.toContain("plain-typed-pass");
  });

  test("plain text in an ordinary field is not remembered", async () => {
    await t.run(["open", t.page()]);
    await t.run(["fill", "@e3", "just a note here"]);
    expect(readSession(ID)!.secrets ?? null).toBeNull();
    t.said.length = 0;
    await t.run(["snapshot"]);
    expect(t.said.join("\n")).toContain("just a note here");
  });

  test("maskRemembered finds the value in plain and JSON-escaped form, inside other text, and leaves other text alone", () => {
    const rec = { secrets: null } as Parameters<typeof rememberSecrets>[0];
    rememberSecrets(rec, ['pa"ss word 99']);
    const text = `a: pa"ss word 99; b: ${JSON.stringify('pa"ss word 99')}; c: nothing here`;
    expect(maskRemembered(rec.secrets, text)).toBe(`a: ${MASK}; b: "${MASK}"; c: nothing here`);
    expect(maskRemembered(null, text)).toBe(text);
    rememberSecrets(rec, ["abc"]); // too short to remember: it would shred ordinary output
    expect(rec.secrets!.items).toHaveLength(2);
  });
});
