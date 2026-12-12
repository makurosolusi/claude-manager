import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { commandGroups } from "../src/commands/commands.registry.ts";
import { run } from "../src/cli.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let out: string[] = [];
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  out = [];
  log = spyOn(console, "log").mockImplementation((s: string) => void out.push(String(s)));
});
afterEach(() => log.mockRestore());

test("supervise is listed once, in the Managers group", () => {
  const hits = commandGroups.filter((g) => g.commands.some((c) => c.name === "supervise")).map((g) => g.title);
  expect(hits).toEqual(["Managers"]);
});

test("`supervise report` is routed to the report", async () => {
  expect(await run(["supervise", "report", "--day", "2026-12-12", "--json"])).toBe(0);
  expect(JSON.parse(out.join("\n"))).toEqual([]);
});
