import { expect, test } from "bun:test";
import { runGroup } from "../src/commands/app.command.ts";
import { agentsListText, managersListText, plainText, statusLineText } from "../src/control/ops.text.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

async function group(args: string[]) {
  const lines: string[] = [];
  const code = await runGroup(args[0]!, args.slice(1), { out: (t) => void lines.push(t), env: {}, ask: null });
  return { code, text: lines.join("\n") };
}

test("agents list prints a table without --json and the exact JSON with it", async () => {
  const text = await group(["agents", "list"]);
  expect(text.code).toBe(0);
  expect(text.text).toMatch(/^coder\s+preset\s+work \(sonnet\)\s+enabled/m);
  expect(text.text).not.toContain("{");
  const json = JSON.parse((await group(["agents", "list", "--json"])).text);
  expect(json).toMatchObject({ ok: true, op: "agents.list", result: { items: expect.any(Array) } });
});

test("managers list says the host is down in words, and keeps the JSON with --json", async () => {
  const text = (await group(["managers", "list"])).text;
  expect(text).toContain("Start it: claude-manager host start");
  expect(text).not.toContain("{");
  expect(JSON.parse((await group(["managers", "list", "--json"])).text).result).toMatchObject({ hostDown: true, action: "start-host" });
});

test("managers list prints one line per manager and counts outside sessions", () => {
  const m = { id: "4b0cf840-1111-4222-8333-444455556666", agent: "manager", status: "working", mode: "chat", cwd: "/work/app" };
  expect(managersListText({ managers: [m], others: [{}, {}], max: 5 })).toBe("4b0cf840  manager  working  chat  /work/app\n2 other live session(s) not owned by the host: claude-manager managers outside");
  expect(managersListText({ managers: [], others: [], max: 5 })).toBe("No managers.");
});

test("statusline use answers with the mode, not the state JSON", () => {
  const view = { mode: "standard", state: "ours", installed: true, etag: "x", preview: { standard: [], minimal: [] }, notes: ["Hidden: disableAllHooks is on (user settings)."] };
  expect(statusLineText(view)).toBe("Status line: Standard\nHidden: disableAllHooks is on (user settings).");
  expect(statusLineText({ ...view, mode: "off", state: "yours", notes: [] })).toContain("Your own status line is kept");
});

test("the fallback prints key: value lines and never JSON braces", () => {
  const out = plainText({ ok: true, items: [{ id: "a", n: 1 }], nested: { x: 1 } });
  expect(out).toBe("ok: true\nitems: 1\n  id=a n=1\nnested: x=1");
  expect(plainText([])).toBe("Nothing found.");
  expect(agentsListText({ items: [] })).toBe("No agents.");
});

test("nested data falls back to compact JSON instead of printing empty", () => {
  expect(plainText({ a: { b: { c: 1 } } })).toBe('a: {"b":{"c":1}}');
  expect(plainText([{ a: { b: 1 } }])).toBe('{"a":{"b":1}}');
});

test("an empty or missing list does not throw", () => {
  expect(agentsListText({})).toBe("No agents.");
  expect(managersListText({})).toBe("No managers.");
});
