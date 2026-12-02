import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { projectAgentPath } from "../src/divisions/divisions.agent.ts";
import { addDivision, clearProjectDefault, removeDivision, setProjectDefault } from "../src/divisions/divisions.service.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const project = () => join(ctx.home, "proj");
const settingsFile = () => projectAgentPath(project());
const read = () => JSON.parse(readFileSync(settingsFile(), "utf8")) as Record<string, unknown>;
const seed = (text: string) => {
  mkdirSync(join(project(), ".claude"), { recursive: true });
  writeFileSync(settingsFile(), text);
};
const withWeb = () => applyConfig((c) => addDivision(c, { id: "web" }).config);
const setDefault = (id: string, opts = {}) => applyConfig((c) => setProjectDefault(c, id, project()), opts);

describe("project default division -> settings.local.json agent", () => {
  test("writes agent next to the other keys with a backup, and removing the default restores the original bytes", async () => {
    const original = `{"permissions":{"allow":["Bash(ls)"]}}`; // test-only
    seed(original);
    await withWeb();
    await setDefault("web");
    expect(read()).toEqual({ permissions: { allow: ["Bash(ls)"] }, agent: "web-manager" });
    const rec = (await loadManifest()).projectAgents![settingsFile()]!;
    expect(rec).toMatchObject({ written: "web-manager" });
    expect(rec.prev).toBeUndefined();
    expect(readFileSync(rec.backup!, "utf8")).toBe(original);

    await applyConfig((c) => clearProjectDefault(c, "web", project()));
    expect(readFileSync(settingsFile(), "utf8")).toBe(original);
    expect((await loadManifest()).projectAgents).toBeUndefined();
  });

  test("Default writes manager; a file we created goes away with the division", async () => {
    await withWeb();
    await setDefault("default");
    expect(read()).toEqual({ agent: "manager" });
    await setDefault("web");
    expect(read()).toEqual({ agent: "web-manager" });
    await applyConfig((c) => removeDivision(c, "web"));
    expect(existsSync(settingsFile())).toBe(false);
  });

  test("an agent the owner set is never replaced without force; force keeps it to put back", async () => {
    seed(`{"agent":"my-own"}`);
    await withWeb();
    const err = await setDefault("web").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toContain("--force");
    expect(read()).toEqual({ agent: "my-own" });
    expect((await loadConfig()).divisions?.projectDefaults).toBeUndefined();

    await setDefault("web", { forceAgentSetting: true });
    expect(read()).toEqual({ agent: "web-manager" });
    await applyConfig((c) => clearProjectDefault(c, "web", project()));
    expect(read()).toEqual({ agent: "my-own" });
  });

  test("an unrelated config change leaves an agent the owner changed by hand alone", async () => {
    await withWeb();
    await setDefault("web");
    seed(`{"agent":"hand-edited"}`);
    await applyConfig((c) => addDivision(c, { id: "api" }).config);
    expect(read()).toEqual({ agent: "hand-edited" });
  });

  test("uninstalling the last install reverts the project agent", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await withWeb();
    await setDefault("web");
    expect(read()).toEqual({ agent: "web-manager" });
    const ops = await uninstall(resolveTarget("user"));
    expect(ops).toContainEqual({ path: settingsFile(), op: "remove" });
    expect(existsSync(settingsFile())).toBe(false);
    expect((await loadManifest()).projectAgents).toBeUndefined();
  });
});
