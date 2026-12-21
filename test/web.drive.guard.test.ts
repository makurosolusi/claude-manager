import { expect, test } from "bun:test";
import { SETTINGS } from "../src/control/config.settings.ts";
import { OWNER_ONLY_KEYS, ownerRoute, ownerSettingRow, refusal, type GuardNode } from "../src/web/lib/drive.guard.ts";

const btn = (more: Partial<GuardNode> = {}): GuardNode => ({ tag: "BUTTON", ...more });
const page: GuardNode = { tag: "MAIN" };

test("OWNER_ONLY_KEYS is exactly the SETTINGS entries marked ownerOnly", () => {
  const fromSource = SETTINGS.filter((s) => s.ownerOnly).map((s) => s.key).sort();
  expect([...OWNER_ONLY_KEYS].sort()).toEqual(fromSource);
});

test("a plain button on an ordinary page is allowed", () => {
  expect(refusal({ route: "/settings/voice", name: "Test everything", chain: [btn(), page] })).toBeNull();
});

test("owner pages and their sub-pages are refused, look-alike paths are not", () => {
  for (const route of ["/settings/protection", "/settings/budget", "/managers/needs-you", "/messages", "/messages/abc", "/machine", "/nodes"]) {
    expect(refusal({ route, name: "Open", chain: [btn()] })).not.toBeNull();
  }
  expect(ownerRoute("/messagesx")).toBe(false);
  expect(ownerRoute("/settings/voice")).toBe(false);
});

test("alertdialog, data-drive=owner, destructive variant and password fields are refused", () => {
  const r = (chain: GuardNode[]) => refusal({ route: "/", name: "OK", chain });
  expect(r([btn(), { tag: "DIV", role: "alertdialog" }])).toContain("confirmation");
  expect(r([btn(), { tag: "SECTION", drive: "owner" }])).toContain("owner");
  expect(r([btn({ variant: "destructive" })])).toContain("destructive");
  expect(r([{ tag: "INPUT", type: "password" }])).toContain("password");
  expect(r([btn({ variant: "outline" }), { tag: "DIV", role: "dialog" }])).toBeNull();
});

test("risky names are refused", () => {
  for (const name of ["Delete chat", "Revoke", "Approve", "Publish release", "Show token", "Kill worker", "Pair a phone"]) {
    expect(refusal({ route: "/", name, chain: [btn()] })).not.toBeNull();
  }
  expect(refusal({ route: "/", name: "Open settings", chain: [btn()] })).toBeNull();
});

test("settings rows of owner-only keys are refused, others are not", () => {
  expect(ownerSettingRow("telegram")).toBe(true); // covers telegram.enabled
  expect(ownerSettingRow("voice")).toBe(true); // covers voice.enabled
  expect(ownerSettingRow("autopilot")).toBe(false);
  expect(ownerSettingRow("theme")).toBe(false);
  expect(ownerSettingRow("logDetail")).toBe(true); // a row named by its config key
  const inRow = (id: string) => refusal({ route: "/settings/managers", name: "On", chain: [btn(), { tag: "DIV", id: `setting-${id}` }] });
  expect(inRow("telegram")).toContain("owner-only");
  expect(inRow("autopilot")).toBeNull();
});
