/** Global agent-browser flags that take a value, so the value is not mistaken for the verb. */
const VALUE_FLAGS = new Set([
  "--session", "--profile", "--config", "--args", "--executable-path", "--user-agent", "--proxy", "--proxy-bypass",
  "--provider", "--device", "--cdp", "--extension", "--download-path", "--state", "--session-name",
]);
/** Global flags without a value. */
const BOOL_FLAGS = new Set(["--json", "--headed", "--debug", "--observe", "--help", "-h"]);

export interface ParsedVerb {
  /** The first word that is not a global flag or its value; "" when there is none. */
  verb: string;
  /** False when a flag before the verb is not one we know: its value could be taken for the verb, so the verb is not trusted. */
  known: boolean;
  /** Every value given to --session, anywhere in argv. */
  sessions: string[];
  /** argv without any --session flag: the caller adds its own. */
  rest: string[];
  /** Index of the verb inside `rest`; -1 when there is none. */
  verbAt: number;
}

/** Finds the verb of an agent-browser command line past the global flags and their values. */
export function parseVerb(argv: string[]): ParsedVerb {
  const sessions: string[] = [];
  const rest: string[] = [];
  let verb = "";
  let known = true;
  let verbAt = -1;
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    const eq = tok.startsWith("--") ? tok.indexOf("=") : -1;
    const name = eq === -1 ? tok : tok.slice(0, eq);
    if (name === "--session") {
      if (eq === -1) i++;
      sessions.push(eq === -1 ? (argv[i] ?? "") : tok.slice(eq + 1));
      continue;
    }
    rest.push(tok);
    if (verb) continue;
    if (!tok.startsWith("-")) {
      verb = tok;
      verbAt = rest.length - 1;
    } else if (VALUE_FLAGS.has(name)) {
      if (eq === -1 && i + 1 < argv.length) rest.push(argv[++i]!);
    } else if (!BOOL_FLAGS.has(name)) {
      known = false;
    }
  }
  return { verb, known, sessions, rest, verbAt };
}
