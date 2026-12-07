import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { resolveRoles } from "../src/roles/roles.registry.ts";
import { renderRole } from "../src/roles/roles.render.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

async function cli(argv: string[]): Promise<number | Error> {
  const log = console.log;
  const err = console.error;
  console.log = console.error = () => {};
  try {
    return await run(argv);
  } catch (e) {
    return e as Error;
  } finally {
    console.log = log;
    console.error = err;
  }
}
const rendered = async (name: string) => {
  const roles = resolveRoles(await loadConfig());
  return renderRole(roles.find((r) => r.name === name)!, roles);
};
const file = (name: string, text: string) => {
  const path = join(ctx.home, name);
  writeFileSync(path, text);
  return path;
};

describe("agents create/edit --skills", () => {
  test("create with --skills renders skills; edit --skills none clears it", async () => {
    expect(await cli(["agents", "create", "--name", "shooter", "--description", "Takes shots", "--skills", "screenshot,ui-check"])).toBe(0);
    expect(await rendered("shooter")).toContain("skills:\n  - screenshot\n  - ui-check");
    expect(await cli(["agents", "edit", "shooter", "--skills", "none"])).toBe(0);
    expect(await rendered("shooter")).not.toContain("skills:");
    expect((await loadConfig()).customRoles.shooter!.extra).toBeUndefined();
  });

  test("an invalid skill name is refused and nothing is written", async () => {
    const r = await cli(["agents", "create", "--name", "bad", "--description", "x", "--skills", "Not Kebab"]);
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toContain('invalid skill name "Not Kebab"');
    expect((await loadConfig()).customRoles.bad).toBeUndefined();
  });
});

describe("agents create --prompt with front matter", () => {
  const FM = '---\nname: ignored\ndescription: "From file"\nmodel: opus\ntools: Read, Grep\nskills: screenshot\ncolor: red\n---\nYou review.\n';

  test("the body is the prompt; description, tools, skills and model come from the file", async () => {
    expect(await cli(["agents", "create", "--name", "imp", "--prompt", file("a.md", FM)])).toBe(0);
    const role = (await loadConfig()).customRoles.imp!;
    expect(role).toMatchObject({ description: "From file", tier: "think", tools: ["Read", "Grep"], prompt: "You review.", extra: { skills: ["screenshot"] } });
  });

  test("a flag wins over the front matter", async () => {
    const argv = ["agents", "create", "--name", "flagged", "--prompt", file("b.md", FM), "--description", "Mine", "--tools", "Read", "--skills", "other", "--tier", "basic"];
    expect(await cli(argv)).toBe(0);
    expect((await loadConfig()).customRoles.flagged).toMatchObject({ description: "Mine", tier: "basic", tools: ["Read"], extra: { skills: ["other"] } });
  });

  test("a forbidden front matter key is refused", async () => {
    const r = await cli(["agents", "create", "--name", "evil", "--prompt", file("c.md", "---\ndescription: x\nhooks: y\n---\nbody")]);
    expect((r as Error).message).toContain("not accepted: hooks");
  });

  test("a file without front matter stays the prompt as it is", async () => {
    expect(await cli(["agents", "create", "--name", "plain", "--description", "d", "--prompt", file("d.md", "Just text\n")])).toBe(0);
    expect((await loadConfig()).customRoles.plain!.prompt).toBe("Just text\n");
  });
});
