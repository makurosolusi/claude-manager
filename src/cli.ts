import pkg from "../package.json" with { type: "json" };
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
  // Same for `mcp serve`: a long-lived stdio server per manager, so it skips the registry too.
  if (cmd === "mcp") return (await import("./commands/mcp.command.ts")).runMcp(rest);
  const { commandGroups, commands } = await import("./commands/commands.registry.ts");
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(renderHelp(commandGroups));
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(pkg.version);
    return 0;
  }
  if (cmd === "help") {
    console.log(rest[0] ? findCommand(commands, rest[0]).usage : renderHelp(commandGroups));
    return 0;
  }
  const command = findCommand(commands, cmd);
  if (rest.includes("-h") || rest.includes("--help")) {
    console.log(command.usage);
    return 0;
  }
  return command.run(rest);
}

if (import.meta.main) {
  try {
    process.exitCode = await run(Bun.argv.slice(2));
  } catch (err) {
    console.error(formatError(err));
    process.exitCode = err instanceof CliError ? err.exitCode : 1;
  }
}
