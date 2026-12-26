import { expect, test } from "bun:test";
import { PERSONAS, personaOf } from "../src/roles/roles.persona.ts";

const NAMES = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic"];

test("every preset has a persona, with unique nicknames", () => {
  expect(Object.keys(PERSONAS).sort()).toEqual([...NAMES].sort());
  const nick = NAMES.map((n) => personaOf(n).nickname);
  expect(new Set(nick).size).toBe(NAMES.length);
  expect(personaOf("coder").nickname).toBe("Cody");
  expect(personaOf("debugger").nickname).toBe("Doc");
});

test("every persona has three non-empty facts and a notFor pointing at a real preset", () => {
  for (const n of NAMES) {
    const p = personaOf(n);
    expect(p.goodFor).toHaveLength(3);
    for (const g of p.goodFor) expect(g.length).toBeGreaterThan(3);
    expect(p.tagline.length).toBeGreaterThan(10);
    expect(p.notFor).not.toBeNull();
    expect(NAMES).toContain(p.notFor!.role);
    expect(p.notFor!.role).not.toBe(n);
  }
});

test("personaOf: custom and external agents get a generic persona named after them; kind overrides a preset name", () => {
  expect(personaOf("ui-ux")).toMatchObject({ nickname: "ui-ux", title: "Custom agent", notFor: null });
  expect(personaOf("Explore", "external").title).toBe("Built-in agent");
  expect(personaOf("coder", "custom").nickname).toBe("coder");
  expect(personaOf("coder", "preset").nickname).toBe("Cody");
  expect(personaOf("constructor").nickname).toBe("constructor"); // prototype keys are not presets
});
