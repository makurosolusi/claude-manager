import { describe, expect, test } from "bun:test";
import { parseDivision } from "../src/config/config.divisions.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { addDivision, assignAgents, unassignAgents, updateDivision } from "../src/divisions/divisions.service.ts";
import { divisionsModule } from "../src/server/divisions.api.ts";
import type { DivisionsResponse } from "../src/server/divisions.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const pack = { ref: "market.example/acme/web", version: "1.2.0", hiredAt: "2026-12-03T00:00:00Z", hired: ["a1"] };
const withPool = async () => {
  const config = await loadConfig();
  return { ...config, customRoles: { ...config.customRoles, a1: { tier: "work" as const, description: "x", tools: ["Read"] } } };
};

describe("division pack", () => {
  test("survives update, assign and unassign", async () => {
    const created = addDivision(await withPool(), { id: "web", name: "Web", pack }).config;
    expect(created.divisions!.list[0]!.pack).toEqual(pack);
    const updated = updateDivision(created, "web", { purpose: "new" });
    expect(updated.divisions!.list[0]!.pack).toEqual(pack);
    const assigned = assignAgents(updated, "web", ["a1"]).config;
    expect(assigned.divisions!.list[0]!.pack).toEqual(pack);
    expect(unassignAgents(assigned, "web", ["a1"]).divisions!.list[0]!.pack).toEqual(pack);
  });

  test("a malformed pack is dropped, not an error", () => {
    for (const bad of [{ ...pack, hired: "a1" }, { ...pack, ref: "" }, { ref: "x" }, "x", [], null]) {
      expect(parseDivision({ id: "web", name: "Web", pack: bad }).pack).toBeUndefined();
    }
  });

  test("the view shows ref and version, or null", async () => {
    const config = addDivision(addDivision(await withPool(), { id: "web", pack }).config, { id: "plain" }).config;
    await saveConfig(config);
    const res = await divisionsModule.read(undefined as never, new URL("http://x/api/divisions"));
    const items = ((await res!.json()) as DivisionsResponse).items;
    const pick = (id: string) => items.find((d) => d.id === id)!.pack;
    expect(pick("web")).toEqual({ ref: pack.ref, version: pack.version, warnings: [] });
    expect(pick("plain")).toBeNull();
    expect(pick("default")).toBeNull();
  });
});
