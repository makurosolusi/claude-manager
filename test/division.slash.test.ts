import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { loadConfig, parseConfig } from "../src/config/config.store.ts";
import { briefList, runBrief } from "../src/divisions/divisions.brief.ts";
import { install } from "../src/install/install.service.ts";
import { renderSlash, slashCli } from "../src/install/install.slash.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { readFacts } from "../src/statusline/statusline.facts.ts";
import { renderStatusLine } from "../src/statusline/statusline.render.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

describe("/division command file", () => {
  const path = () => join(ctx.claude, "commands", "division.md");
  const doInstall = async (o = {}) => install(resolveTarget("user"), await loadConfig(), o);
  const opOf = (ops: { path: string; op: string }[]) => ops.find((o) => o.path === path())?.op;

  test("frontmatter parses; it runs and pre-approves exactly `divisions --brief` with the arguments", () => {
    const text = renderSlash("'/opt/my cm/claude-manager'");
    const lines = text.split("\n");
    expect(lines[0]).toBe("---");
    const front = Bun.YAML.parse(lines.slice(1, lines.indexOf("---", 1)).join("\n")) as Record<string, unknown>;
    expect(front["allowed-tools"]).toEqual(["Bash('/opt/my cm/claude-manager' divisions --brief *)", "PowerShell('/opt/my cm/claude-manager' divisions --brief *)"]);
    expect(front["disable-model-invocation"]).toBe(true);
    expect(text).toContain("\n!`'/opt/my cm/claude-manager' divisions --brief $ARGUMENTS`\n");
  });

  test("the binary path per platform", () => {
    expect(slashCli(["/home/a/.claude-manager/bin/claude-manager"], "linux")).toBe("/home/a/.claude-manager/bin/claude-manager");
    expect(slashCli(["/Users/a b/bin/claude-manager"], "darwin")).toBe("'/Users/a b/bin/claude-manager'");
    expect(slashCli(["/usr/bin/bun", "/src/cli.ts"], "darwin")).toBe("/usr/bin/bun /src/cli.ts");
    expect(slashCli(["C:\\Users\\a\\.claude-manager\\bin\\claude-manager.exe"], "win32")).toBe("C:/Users/a/.claude-manager/bin/claude-manager.exe");
    // A space (or a quote, `&`, `$`...) would split or break in one of the two shells: the PATH name instead.
    expect(slashCli(["C:\\Users\\a b\\.claude-manager\\bin\\claude-manager.exe"], "win32")).toBe("claude-manager");
    expect(slashCli(["C:\\Users\\$x\\claude-manager.exe"], "win32")).toBe("claude-manager");
  });

  test("install writes it, again is unchanged, an older one is updated, uninstall removes it and the folder it made", async () => {
    expect(opOf(await doInstall())).toBe("create");
    expect(readFileSync(path(), "utf8")).toContain("divisions --brief $ARGUMENTS");
    expect(opOf(await doInstall())).toBe("unchanged");
    const manifestFile = join(ctx.app, "manifest.json");
    const m = JSON.parse(readFileSync(manifestFile, "utf8"));
    const rec = Object.values(m.installs as Record<string, { slash: { sha256: string } }>)[0]!;
    writeFileSync(path(), "old version");
    rec.slash.sha256 = new Bun.CryptoHasher("sha256").update("old version").digest("hex");
    writeFileSync(manifestFile, JSON.stringify(m));
    expect(opOf(await doInstall())).toBe("update");
    expect(readFileSync(path(), "utf8")).toContain("divisions --brief");
    expect(opOf(await uninstall(resolveTarget("user")))).toBe("remove");
    expect(existsSync(join(ctx.claude, "commands"))).toBe(false);
  });

  test("a user-edited one is kept by install, --force and uninstall; their own commands folder stays", async () => {
    mkdirSync(join(ctx.claude, "commands"), { recursive: true });
    writeFileSync(join(ctx.claude, "commands", "mine.md"), "mine");
    await doInstall();
    writeFileSync(path(), "edited");
    for (const o of [{}, { force: true }]) expect(opOf(await doInstall(o))).toBe("keep-modified");
    expect(opOf(await uninstall(resolveTarget("user")))).toBe("keep-modified");
    expect(readFileSync(path(), "utf8")).toBe("edited");
    expect(readFileSync(join(ctx.claude, "commands", "mine.md"), "utf8")).toBe("mine");
  });

  test("a user's own division.md is never touched", async () => {
    mkdirSync(join(ctx.claude, "commands"), { recursive: true });
    writeFileSync(path(), "mine");
    expect(opOf(await doInstall())).toBe("keep-modified");
    await uninstall(resolveTarget("user"));
    expect(readFileSync(path(), "utf8")).toBe("mine");
  });

  test("project scope writes none", async () => {
    mkdirSync(join(ctx.home, "p"));
    await install(resolveTarget("project", join(ctx.home, "p")), await loadConfig());
    expect(existsSync(join(ctx.home, "p", ".claude", "commands"))).toBe(false);
  });
});

// test-only fixtures
const divisions = {
  list: [{ id: "backend", name: "Backend", purpose: "", manager: "manager", roster: ["coder", "tester"] }],
  projectDefaults: { "/w/shop": "backend" },
};
const config = parseConfig(JSON.stringify({ divisions }), "test-only");

describe("divisions --brief", () => {
  test("one line per division: marker on the project's, nickname, division, bots", () => {
    const lines = briefList(config, "/w/shop").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^ {2}Max\s+Default\s+\d+ bots$/);
    expect(lines[1]).toMatch(/^\* \S+\s+Backend\s+2 bots$/);
    expect(lines[2]).toBe("Switch: /division <name>");
    expect(briefList(config, "/elsewhere").split("\n")[0]).toStartWith("* Max");
  });

  const brief = async (args: string[], sw?: (a: string[]) => Promise<number>) => {
    let text = "";
    const switched: string[][] = [];
    const code = await runBrief(args, { loadConfig: () => config, project: "/w/shop", out: (t) => void (text += t), switch: sw ?? (async (a) => (switched.push(a), 0)) });
    return { code, text, switched };
  };

  test("no argument lists, a name switches, an unknown name lists the valid ones; always 0", async () => {
    expect((await brief([])).text).toContain("Backend");
    const hit = await brief(["backend"]);
    expect(hit.switched).toEqual([["backend"]]);
    const miss = await brief(["nope"]);
    expect(miss).toMatchObject({ code: 0, switched: [] });
    expect(miss.text).toStartWith('Unknown division "nope". Divisions:\n');
    expect(miss.text).toContain("Backend");
  });

  test("a refused switch prints why and still exits 0", async () => {
    const out = await brief(["backend"], async () => { throw new CliError("an agent you set yourself is there; use --force"); });
    expect(out).toMatchObject({ code: 0, text: "claude-manager divisions --brief: an agent you set yourself is there; use --force\n" });
  });

  test("the switch options parse like switch: --manager abc backend switches backend", async () => {
    const out = await brief(["--manager", "abc", "backend"]);
    expect(out.switched).toEqual([["--manager", "abc", "backend"]]);
  });

  test("bad options, shell characters and any other failure print a message and exit 0", async () => {
    for (const [args, says] of [[["--bogus", "backend"], "--bogus"], [["--manager"], "--manager"], [["backend;rm", "-rf"], "shell characters"]] as const) {
      const out = await brief([...args]);
      expect(out.code).toBe(0);
      expect(out.switched).toEqual([]);
      expect(out.text).toStartWith("claude-manager divisions --brief: ");
      expect(out.text).toContain(says);
    }
  });

  test("a corrupt config.json prints the error and exits 0", async () => {
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(join(ctx.app, "config.json"), "{ not json");
    let text = "";
    expect(await runBrief([], { project: "/w/shop", out: (t) => void (text += t) })).toBe(0);
    expect(text).toStartWith("claude-manager divisions --brief: ");
  });
});

describe("status line /division hint", () => {
  const input = { agent: { name: "backend-manager" }, model: { display_name: "Opus" } };
  const team = { division: "Backend", agents: ["coder", "tester"] };
  const first = (n: number | undefined, color = false) => renderStatusLine(input, { team, divisions: n }, { style: "standard", columns: 100, color })[0]!;

  test("shown after the division only when more than one exists, dim in colour", () => {
    expect(first(2)).toBe("backend-manager · Backend (2 agents) · /division · Opus");
    expect(first(1)).toBe("backend-manager · Backend (2 agents) · Opus");
    expect(first(undefined)).not.toContain("/division");
    expect(first(3, true)).toContain("\x1b[2m/division\x1b[0m");
  });

  test("dropped first when the line is narrow", () => {
    expect(renderStatusLine(input, { team, divisions: 2 }, { style: "standard", columns: 46 })[0]).not.toContain("/division");
  });
});

test("the facts count the divisions, Default included", async () => {
  expect((await readFacts({})).facts.divisions).toBe(1);
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(join(ctx.app, "config.json"), JSON.stringify({ divisions }));
  expect((await readFacts({})).facts.divisions).toBe(2);
});
