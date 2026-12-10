import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { pickBackend, type Backend } from "../secrets/secrets.backend.ts";
import { auditExec, hasTerminal } from "../secrets/secrets.audit.ts";
import { execWithSecret } from "../secrets/secrets.exec.ts";
import { readIndex, updateIndex } from "../secrets/secrets.index.ts";
import { readSecretValue } from "../secrets/secrets.input.ts";
import { assertSecretName } from "../secrets/secrets.names.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager secret <set|list|rm|exec> ...

A secret is stored once by the owner and used by name; its value is never printed, never in a flag.
  secret set <name> [--note "..."]     Owner only. Reads the value from a hidden prompt or from stdin
  secret list                          Names, notes, created, last used (no values)
  secret rm <name>                     Owner only
  secret exec <name> [--env VAR | --stdin] -- <cmd...>
                                       Run cmd with the value in env var VAR (default SECRET) or on its stdin.
                                       The exit code is cmd's; the value is replaced by *** in its output.

Names: [a-z0-9][a-z0-9-_.]{0,63}. Stored in the login Keychain (macOS) or libsecret / a mode-600 file (Linux).
Agents: never write a secret value in a brief, prompt or note. Ask the owner to run "secret set", then use "secret exec".`;

const EXIT_USAGE = 2;
const usage = (why: string) => new CliError(`${why}\n${USAGE}`, EXIT_USAGE);
const DEFAULT_ENV = "SECRET";
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface SecretDeps { platform?: NodeJS.Platform; caller?: Caller; backend?: Backend; readValue?: () => Promise<string>; out?: (t: string) => void; execOut?: (b: Buffer) => void; execErr?: (b: Buffer) => void; hasTty?: () => boolean }

async function setSecret(rest: string[], d: SecretDeps, backend: Backend): Promise<void> {
  const [name, ...flags] = rest;
  const note = flags[0] === "--note" ? flags[1] : undefined;
  if (flags.length && (flags.length !== 2 || note === undefined)) throw usage('secret set: expected <name> [--note "..."]');
  assertSecretName(name);
  await backend.put(name!, await (d.readValue ?? readSecretValue)());
  await updateIndex((idx) => { idx[name!] = { created: (Object.hasOwn(idx, name!) ? idx[name!]!.created : undefined) ?? new Date().toISOString(), ...(note ? { note } : Object.hasOwn(idx, name!) && idx[name!]!.note ? { note: idx[name!]!.note } : {}) }; });
  (d.out ?? console.log)(`Stored secret ${name} in ${backend.label}. Use it with: claude-manager secret exec ${name} --env SECRET -- your-command`);
}

async function execSecret(rest: string[], d: SecretDeps, backend: Backend, caller: Caller): Promise<number> {
  const split = rest.indexOf("--");
  if (split < 0 || split === rest.length - 1) throw usage("secret exec: put the command after --");
  const [name, ...flags] = rest.slice(0, split);
  const cmd = rest.slice(split + 1);
  assertSecretName(name);
  const viaStdin = flags.length === 1 && flags[0] === "--stdin";
  if (!viaStdin && flags.length && !(flags.length === 2 && flags[0] === "--env" && ENV_NAME_RE.test(flags[1]!))) throw usage("secret exec: expected [--env VAR | --stdin]");
  if (!Object.hasOwn(await readIndex(), name!)) throw new CliError(`No secret named ${name}. Run: claude-manager secret list`, 1, "not_found");
  const value = await backend.read(name!);
  if (value === null || value === "") throw new CliError(`Secret ${name} is in the index but ${backend.label} has no value. Ask the owner to run: claude-manager secret set ${name}`, 1, "not_found");
  const warn = auditExec(caller, name!, cmd[0]!);
  if (warn) process.stderr.write(`secret exec: ${warn}\n`);
  await updateIndex((idx) => { if (Object.hasOwn(idx, name!)) idx[name!]!.lastUsed = new Date().toISOString(); });
  return execWithSecret(value, cmd, { env: viaStdin ? null : flags[1] ?? DEFAULT_ENV, out: d.execOut, err: d.execErr });
}

/** Runs `claude-manager secret ...`; returns the exit code. */
export async function runSecret(args: string[], d: SecretDeps = {}): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === undefined || sub === "-h" || sub === "--help") { (d.out ?? console.log)(USAGE); return 0; }
  if (!["set", "list", "rm", "exec"].includes(sub)) throw usage(`secret: unknown subcommand "${sub}"`);
  const caller = d.caller ?? callerOf();
  const backend = d.backend ?? pickBackend(d.platform);
  if (sub === "set" || sub === "rm") {
    ownerOnly(caller, `secret ${sub}`);
    // The agent marker is read from env, which a command can clear; a person at a terminal is what it can't fake.
    if (!(d.hasTty ?? hasTerminal)()) throw new CliError(`Only the owner can do this: secret ${sub}. Run it yourself in a terminal; it needs a controlling terminal.`, 1, "conflict");
  }
  if (sub === "set") { await setSecret(rest, d, backend); return 0; }
  if (sub === "exec") return execSecret(rest, d, backend, caller);
  const out = d.out ?? console.log;
  if (sub === "list") {
    const rows = Object.entries(await readIndex());
    out(rows.length ? rows.map(([n, m]) => `${n.padEnd(24)} created ${m.created.slice(0, 10)}  last used ${m.lastUsed?.slice(0, 10) ?? "never"}${m.note ? `  ${m.note}` : ""}`).join("\n") : "no secrets stored");
    return 0;
  }
  const name = assertSecretName(rest[0]);
  if (rest.length !== 1) throw usage("secret rm: expected <name>");
  if (!Object.hasOwn(await readIndex(), name)) throw new CliError(`No secret named ${name}.`, 1, "not_found");
  await backend.remove(name);
  await updateIndex((idx) => { delete idx[name]; });
  out(`Removed secret ${name}.`);
  return 0;
}

export const secretCommand: Command = {
  name: "secret", summary: "Store a secret once and use it by name (the value is never printed)", usage: USAGE,
  run: (args) => runSecret(args),
};
