import { expect, test } from "bun:test";
import { projectRoot } from "../src/web/lib/project.root.ts";

const demo = { id: "/Users/x/Projects/demo", name: "demo", path_display: "~/Projects/demo" };
const masked = { id: "~/Projects/shop", name: "shop", path_display: "~/Projects/shop" };

test("a full path, a shortened or masked one and any letter case find the project", () => {
  expect(projectRoot("/Users/x/Projects/demo", [masked, demo])).toBe(demo);
  expect(projectRoot("/users/x/projects/Demo", [demo])).toBe(demo);
  expect(projectRoot("~/projects/demo", [demo])).toBe(demo);
  expect(projectRoot("~/Projects/shop", [demo, masked])).toBe(masked);
});

test("an unknown or missing root, or unread roots, find nothing", () => {
  expect(projectRoot("/Users/x/Projects/gone", [demo])).toBeUndefined();
  expect(projectRoot(undefined, [demo])).toBeUndefined();
  expect(projectRoot(demo.id, undefined)).toBeUndefined();
});
