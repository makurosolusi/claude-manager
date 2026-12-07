import { describe, expect, test } from "bun:test";
import { renderRole } from "../src/roles/roles.render.ts";

describe("renderRole skills", () => {
  const role = { name: "a", tier: "work", description: "d", prompt: "p", extra: { skills: ["one", "two"], maxTurns: 3 } } as never;
  test("writes skills as the documented YAML block list, other extras on one line", () => {
    const md = renderRole(role, []);
    expect(md).toContain("skills:\n  - one\n  - two\n");
    expect(md).toContain("maxTurns: 3");
  });
  test("an empty list writes no skills key", () => {
    expect(renderRole({ ...(role as object), extra: { skills: [] } } as never, [])).not.toContain("skills");
  });
});
