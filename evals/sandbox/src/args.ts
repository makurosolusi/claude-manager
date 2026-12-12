/** Argument parsing: `todo <command> [positional...] [--flag [value]]`. */
export const KNOWN_FLAGS = ["all", "tag", "due", "page", "size", "help"];
const BOOLEAN_FLAGS = ["all", "help"];

export interface Parsed {
  command: string;
  positional: string[];
  flags: Record<string, string | true>;
}

/** Splits argv; throws a usage message for unknown flags or missing values. */
export function parseArgs(argv: string[]): Parsed {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Parsed["flags"] = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!KNOWN_FLAGS.includes(name)) throw new Error(`unknown flag --${name}`);
    if (BOOLEAN_FLAGS.includes(name)) {
      flags[name] = true;
      continue;
    }
    const value = rest[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    flags[name] = value;
  }
  return { command, positional, flags };
}

/** A positive integer flag, or `fallback` when absent; throws on anything else. */
export function intFlag(flags: Parsed["flags"], name: string, fallback: number): number {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : 0;
  if (n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}
