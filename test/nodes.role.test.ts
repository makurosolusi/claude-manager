import { expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { joinRole, leaveRole, readRole, roleFile } from "../src/nodes/nodes.role.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

test("no file reads as null; join writes a 0600 record; a second principal is added", () => {
  expect(readRole()).toBeNull();
  joinRole("noc-1", { id: "lap1", name: "laptop" }, 1);
  expect(statSync(roleFile()).mode & 0o777).toBe(0o600);
  joinRole("noc-1", { id: "lap2", name: "phone" }, 2);
  joinRole("noc-1", { id: "lap1", name: "laptop2" }, 3); // same id replaces
  const role = readRole()!;
  expect(role.nodeName).toBe("noc-1");
  expect(role.principals.map((p) => [p.id, p.name])).toEqual([["lap2", "phone"], ["lap1", "laptop2"]]);
});

test("leave removes one principal and deletes the file with the last", () => {
  joinRole("n", { id: "a", name: "A" });
  joinRole("n", { id: "b", name: "B" });
  expect(leaveRole("a")).toBe(true);
  expect(readRole()!.principals.map((p) => p.id)).toEqual(["b"]);
  expect(leaveRole("zzz")).toBe(false);
  expect(leaveRole("b")).toBe(true);
  expect(existsSync(roleFile())).toBe(false);
});

test("a broken file reads as null without throwing; bad input is refused", () => {
  joinRole("n", { id: "a", name: "A" });
  writeFileSync(roleFile(), "{not json");
  expect(readRole()).toBeNull();
  expect(() => joinRole("n", { id: "bad id!", name: "A" })).toThrow(/invalid principal id/);
  expect(() => joinRole(" ", { id: "a", name: "A" })).toThrow(/node name/);
});
