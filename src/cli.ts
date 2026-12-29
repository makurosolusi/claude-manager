import pkg from "../package.json" with { type: "json" };
import { isCompiledBinary } from "./update/compiled.binary.ts";
import { CliError, formatError } from "./cli.error.ts";
import type { Command } from "./commands/command.types.ts";

const BIN = "claude-manager";

function renderHelp(groups: { title: string; commands: Command[] }[]): string {
  const width = Math.max(...groups.flatMap((g) => g.commands.map((c) => c.name.length)), 4);
  const row = (name: string, summary: string) => `  ${name.padEnd(width)}  ${summary}`;
  const sections = groups.flatMap((g, i) => [
    ...(i ? [""] : []),
    `${g.title}:`,
    ...g.commands.map((c) => row(c.name, c.summary)),
    ...(i === groups.length - 1 ? [row("help", "Show help for a command")] : []),
  ]);
  return [
    `${BIN} ${pkg.version} — smart model roles and local usage analytics for Claude Code`,
    "",
    `Usage: ${BIN} <command> [options]`,
    "",
    ...sections,
    "",
    "Global options:",
    "  -h, --help     Show help",
    "  -v, --version  Show version",
    "",
    `Start here: ${BIN} doctor`,
  ].join("\n");
}

function findCommand(commands: Command[], name: string) {
  const command = commands.find((c) => c.name === name);
  if (!command) throw new CliError(`unknown command "${name}". Run "${BIN} --help".`);
  return command;
}

export async function run(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  // Fast path: the hook runs on every tool call, so it must not load the registry, sqlite, the dashboard or React.
  if (cmd === "hook") {
    (await import("./policy/policy.hook.env.ts")).pinInstalledHook(); // before anything reads the environment
    return (await import("./commands/hook.command.ts")).runHook(rest);
  }
  // Same for the status line, which every session runs every few seconds; a project's env must not redirect it either.
  if (cmd === "statusline" && !rest.length) {
    (await import("./policy/policy.hook.env.ts")).pinInstalledHook();
    return (await import("./statusline/statusline.run.ts")).runStatusLine();
  }
  // Same for `mcp serve`: a long-lived stdio server per manager, so it skips the registry too.
  if (cmd === "mcp") return (await import("./commands/mcp.command.ts")).runMcp(rest);
  if (cmd === "speech-engine") return (await import("./commands/speech.engine.command.ts")).runSpeechEngine(rest);
  if (cmd === "-v" || cmd === "--version") {
    console.log(pkg.version);
    return 0;
  }
  const { commandGroups, commands } = await import("./commands/commands.registry.ts");
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(renderHelp(commandGroups));
    return 0;
  }
  if (cmd === "help") {
    console.log(rest[0] ? findCommand(commands, rest[0]).usage : renderHelp(commandGroups));
    return 0;
  }
  const { tryUnknown, withTry } = await import("./guide/guide.hint.ts");
  const command = commands.find((c) => c.name === cmd);
  if (!command) throw new CliError(`unknown command "${cmd}". Run "${BIN} --help".\nTry: ${tryUnknown(commands, cmd, rest)}`);
  // A tool's own arguments follow `--` and are its own. Only `tools`: the protection guard (policy.three.ts) takes a
  // help flag anywhere to mean nothing changes, so every other command must keep that true.
  const tail = command.name === "tools" ? rest.indexOf("--") : -1;
  if ((tail < 0 ? rest : rest.slice(0, tail)).some((w) => w === "-h" || w === "--help")) {
    console.log(command.usage);
    return 0;
  }
  try {
    return await command.run(rest);
  } catch (err) {
    throw withTry(err, command, rest);
  }
}

// A Windows binary built with `splitting` (scripts/build.ts) reports import.meta.main false for this entry, so it ran
// nothing and exited 0. Nothing in src imports this file, so in a compiled binary (not run by bun itself) it is the entry.
// The speech engine's thread (src/speech/local/local.asr.thread.ts) is this program again, and no main either.
if (import.meta.main || isCompiledBinary() || !Bun.isMainThread) {
  try {
    const args = Bun.argv.slice(2);
    process.exitCode = (await (await import("./cli.doubleclick.ts")).pauseIfDoubleClicked(args)) ? 0 : await run(args);
  } catch (err) {
    console.error(formatError(err));
    process.exitCode = err instanceof CliError ? err.exitCode : 1;
  }
}
