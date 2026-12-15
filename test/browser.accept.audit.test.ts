import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { runBrowser } from "../src/commands/browser.command.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// Wave 4 acceptance finding: plan decision 13 says "paused/denied logged", yet only the exit-75 pause writes a deny
// line. Refusals made by the command guards (another agent's session, `browser login`, a file: URL) leave no audit line.
// These tests fail until a refused browser action is audited as decision "deny".

let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const io = (who = caller()): BrowserIo => ({ deps: rig.deps, caller: who, out: () => {}, err: () => {} });
const lines = (): { decision: string; rule: string }[] =>
  existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const denies = () => lines().filter((l) => l.decision === "deny" && l.rule.startsWith("browser:"));

test("an agent closing another agent's session is refused and audited as deny", async () => {
  await runBrowser(["open", `${site.url}/account`, "--profile", "admin"], io());
  const other = { agent: true, id: "zzzzzzzz9999", by: "manager:zzzzzzzz9999" };
  await expect(runBrowser(["close", "b-abcdef12-1"], io(other))).rejects.toThrow(/belongs to another session/);
  expect(denies().length).toBe(1);
});

test("an agent running browser login is refused and audited as deny", async () => {
  await expect(runBrowser(["login", "admin"], io())).rejects.toThrow(/owner-only/);
  expect(denies().length).toBe(1);
});

test("open of a file: URL is refused and audited as deny", async () => {
  await expect(runBrowser(["open", "file:///etc/hosts"], io())).rejects.toThrow(/only http and https/);
  expect(denies().length).toBe(1);
});
