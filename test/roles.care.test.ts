import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportAgentFile } from "../src/agentfile/agentfile.export.ts";
import { careOf } from "../src/config/model.care.ts";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import { renderDivisionManager } from "../src/install/install.divisions.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { backupRole } from "../src/market/market.fire.ts";
import { renderAgentDraft } from "../src/market/market.publish.render.ts";
import { PRESET_ROLES, type Role } from "../src/roles/roles.presets.ts";
import { careBlock } from "../src/roles/roles.care.ts";
import { renderRole } from "../src/roles/roles.render.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const preset = (name: string) => PRESET_ROLES.find((r) => r.name === name)!;
const render = (role: Role) => renderRole(role, PRESET_ROLES);
const sections = (text: string) => text.split("## Check yourself").length - 1;
const withModel = (name: string, model: string): Role => ({ ...preset(name), model });
const custom = (prompt: string): Role => ({ name: "mine", description: "Mine.", tier: "work", prompt, source: "custom", tools: ["Read", "Edit", "Bash"] });

describe("Check yourself per model", () => {
  test("careOf matches the family, in a full id too", () => {
    expect(["haiku", "claude-haiku-5-5", "opus", "fable", "claude-opus-5-6", "sonnet", "inherit", "my-model", ""].map(careOf))
      .toEqual(["steps", "steps", "none", "none", "none", "checks", "checks", "checks", "checks"]);
  });

  test("1: coder (sonnet) has the section once, between the last working rule and Report", () => {
    const text = render(preset("coder"));
    expect(sections(text)).toBe(1);
    const at = text.indexOf("## Check yourself");
    expect(at).toBeGreaterThan(text.indexOf("- Deleting files: run `rm`"));
    expect(at).toBeLessThan(text.indexOf("## Report\nYou report"));
    expect(text).toContain("- Start: `git status` and `git log -1`");
    expect(text).toContain("- Open choices: where the brief can be read in two ways.");
    expect(text).not.toContain("one at a time");
    expect(text).not.toMatch(/\{\{|\{[A-Z_]+\}/); // no unfilled placeholder
  });

  test("2 and 3: agents that don't edit get the read-only text; only haiku is told to answer only what is asked", () => {
    for (const [name, only] of [["researcher", true], ["reviewer", false]] as const) {
      const text = render(preset(name));
      expect(sections(text)).toBe(1);
      expect(text).toContain("- Before you read, write down each question or check of the brief, numbered.");
      expect(text).not.toContain("Before your first change");
      expect(text.includes("- Answer only what is asked: no advice, no design;")).toBe(only);
    }
  });

  test("4: an editor without Bash gets no Start line", () => {
    const text = render(preset("writer"));
    expect(text).toContain("Before your first change, write down:\n- Results:");
    expect(text).not.toContain("- Start:");
  });

  test("5 and 7: haiku gets fixed steps, sonnet, inherit and unknown models the checks", () => {
    for (const model of ["haiku", "claude-haiku-5-5"]) {
      const text = render(withModel("coder", model));
      expect(text).toContain("Do the brief's steps in its order, one at a time, and check each before the next.\nBefore your first change");
      expect(text).toContain("- Open choices: choose nothing yourself.");
    }
    for (const model of ["claude-sonnet-5-6", "inherit", "my-model"]) {
      expect(careBlock(withModel("coder", model))).toBe(careBlock(preset("coder")));
    }
  });

  test("6 and 8: opus, and every manager on any model, get none", () => {
    for (const model of ["opus", "claude-opus-5-6"]) expect(sections(render(withModel("coder", model)))).toBe(0);
    for (const name of ["architect", "critic", "manager", "central"]) expect(sections(render(preset(name)))).toBe(0);
    for (const name of ["manager", "central"]) expect(sections(render(withModel(name, "sonnet")))).toBe(0);
    for (const roster of [["coder"], []]) {
      const division = renderDivisionManager({ id: "web", name: "Web", purpose: "", manager: "manager", roster }, [withModel("manager", "sonnet"), preset("coder")]);
      expect(division.name).toBe("web-manager");
      expect(sections(division.content)).toBe(0);
    }
    // A worker that merely ends in "-manager" is still a worker.
    expect(sections(render({ ...custom("Mine."), name: "release-manager" }))).toBe(1);
  });

  test("9 and 10: a custom prompt keeps the owner's text and gets the section once", () => {
    const plain = custom("Mine.\n## Report\nMy own report.");
    const text = render(plain);
    expect(text).toContain(`${plain.prompt}\n\n${careBlock(plain)}\n`);
    expect(sections(text)).toBe(1);
    expect(text).not.toContain("STATUS: DONE");
    const ruled = render(custom("Mine.\n{{WORKER_RULES}}"));
    expect(sections(ruled)).toBe(1);
    expect(ruled.indexOf("## Check yourself")).toBeLessThan(ruled.indexOf("## Report\n"));
  });

  test("a prompt that already holds the section gets no second one", () => {
    const hired = custom(render(preset("coder")));
    expect(careBlock(hired)).toBe("");
    expect(sections(render(hired))).toBe(1);
    expect(sections(render(custom("Mine.\r\n## Check yourself\r\nMy own list.\r\n{{WORKER_RULES}}")))).toBe(1);
    // The words inside a sentence are no heading.
    expect(careBlock(custom("Add a ## Check yourself part."))).not.toBe("");
  });

  test("a division manager with an own base prompt and an empty roster gets none", () => {
    const base: Role = { ...custom("I run the division."), name: "boss", model: "sonnet", tools: ["Agent", "Read", "Bash"] };
    const file = renderDivisionManager({ id: "web", name: "Web", purpose: "", manager: "boss", roster: [] }, [base]);
    expect(sections(file.content)).toBe(0);
  });

  test("coder on sonnet and researcher on haiku carry the new words once", () => {
    const coder = render(withModel("coder", "sonnet"));
    expect(sections(coder)).toBe(1);
    expect(coder).toContain("belong to it: update those in files you may change, name the others in the report.");
    const researcher = render(withModel("researcher", "haiku"));
    expect(sections(researcher)).toBe(1);
    expect(researcher).toContain("no advice, no design; a follow-up fits in the report's Next line.");
    // The coder's own stop rule and the section give one rule for a small choice.
    expect(coder.match(/easy to undo: take the simplest and name it in the report/gi)).toHaveLength(2);
  });

  test("11: copies that leave the machine or can be imported again carry no section", async () => {
    expect(sections(renderRole(preset("coder"), [], { care: false }))).toBe(0);
    expect(sections(renderRole(custom("Mine."), [], { care: false }))).toBe(0);
    const base: Config = await loadConfig();
    const config: Config = { ...base, customRoles: { mine: { description: "Mine.", tier: "work", prompt: "Mine.\n{{WORKER_RULES}}", tools: ["Read", "Edit", "Bash"] } } };
    const exported = JSON.parse((await exportAgentFile(config, "mine")).text).agent.content as string;
    const draft = renderAgentDraft(config, "mine").agentMd;
    const backup = readFileSync(await backupRole(config, "mine"), "utf8");
    for (const text of [exported, draft, backup]) {
      expect(text).toContain("## Working rules");
      expect(sections(text)).toBe(0);
    }
  });

  test("12: install over the previous version's agent files rewrites them, with no conflict", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    const path = join(ctx.claude, "agents", "coder.md");
    const current = readFileSync(path, "utf8");
    const previous = current.replace(`${careBlock(preset("coder"))}\n\n`, "");
    expect(previous).not.toBe(current);
    writeFileSync(path, previous);
    const manifest = await loadManifest();
    manifest.installs[target.settingsPath]!.files[path]!.sha256 = sha256(previous);
    await saveManifest(manifest);
    const ops = await install(target, await loadConfig());
    expect(ops.find((o) => o.path === path)?.op).toBe("update");
    expect(ops.filter((o) => o.op === "conflict" || o.op === "skipped")).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(current);
  });
});
