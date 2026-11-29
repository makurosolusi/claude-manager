import { CliError } from "../cli.error.ts";

/** A usage error in the CLI format `<command>: <problem>.`, followed by the command's full `Usage:` block as the fix. */
export const usageError = (command: string, problem: string, usage: string): CliError => new CliError(`${command}: ${problem}.\n\n${usage}`);
