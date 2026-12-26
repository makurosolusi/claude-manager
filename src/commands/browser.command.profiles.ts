import { CliError } from "../cli.error.ts";
import { runDetection } from "../browser/browser.detect.ts";
import { ensureAgentBrowser } from "../browser/browser.install.ts";
import { listProfiles, noteProfile } from "../browser/browser.profiles.ts";
import { trashProfiles } from "../browser/browser.profiles.trash.ts";
import { TRASH_RETENTION_DAYS } from "../machine/trash.store.ts";
import { ownerOnly } from "./browser.command.guard.ts";
import type { BrowserIo } from "./browser.command.io.ts";

/** `browser profiles [list|note <name> <text>|rm <name>]`. */
export async function runProfiles(args: string[], io: BrowserIo): Promise<number> {
  const [sub = "list", name, ...text] = args;
  if (sub === "list") {
    const all = listProfiles();
    io.out(all.length ? all.map((p) => [p.name.padEnd(16), (p.lastLoginAt ? `logged in ${p.lastLoginAt}` : "no login yet").padEnd(36), p.heldBy ? "in use" : "free", p.note].join(" ").trimEnd()).join("\n") : "No profiles yet. Create one with `claude-manager browser login <name>`.");
    return 0;
  }
  if (!name) throw new CliError(`profiles ${sub}: a profile name is needed.`);
  if (sub === "note") {
    await noteProfile(name, { note: text.join(" ") });
    io.out(`Noted profile ${name}.`);
    return 0;
  }
  if (sub === "rm") {
    ownerOnly(io.caller, "browser profiles rm", "profiles-rm");
    const [skip] = (await trashProfiles([name], { own: true })).skipped;
    if (skip) throw new CliError(`profiles rm ${name}: ${skip.reason}.`);
    io.out(`Moved profile ${name} and its saved logins to the Trash. To get it back within ${TRASH_RETENTION_DAYS} days: \`claude-manager dashboard\`, then Machine > Trash > Restore.`);
    return 0;
  }
  throw new CliError(`profiles: unknown subcommand "${sub}". Use list, note <name> <text> or rm <name>.`);
}

/** The pinned agent-browser; a plain error (reason "server": setup or network, not the command line) when it cannot be installed. */
async function binary(): Promise<string> {
  try {
    return await ensureAgentBrowser();
  } catch (e) {
    throw new CliError(`Could not install agent-browser: ${(e as Error).message}. Check the network, then run \`claude-manager browser install\`.`, 1, "server");
  }
}

/** `browser check`: visits the bot-detection pages, saves screenshots and prints where they are (no scoring). */
export async function runCheck(io: BrowserIo): Promise<number> {
  const { pages } = await runDetection({ bin: await binary(), chrome: await io.deps.chrome() });
  io.out(pages.map((p) => `${p.name.padEnd(12)} ${p.shot ?? `failed: ${p.error}`}`).join("\n"));
  io.out("Open the screenshots to read the results; nothing is scored.");
  return pages.some((p) => p.shot) ? 0 : 1;
}

/** Seams for `browser install --with-deps`; defaults run the real binary on this machine. */
export interface InstallDeps {
  platform?: NodeJS.Platform;
  /** Runs `<bin> install --with-deps` with the terminal attached (sudo may ask for a password); returns its exit code. */
  runWithDeps?: (bin: string) => Promise<number>;
}

const runAttached = async (bin: string): Promise<number> => Bun.spawn([bin, "install", "--with-deps"], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;

/**
 * `browser install [--with-deps]`: makes sure the pinned agent-browser is on this machine. With --with-deps (Linux only)
 * it also runs the binary's own `install --with-deps`: Chrome for Testing plus the system libraries Chrome needs, through
 * the package manager as root or sudo. That cannot be done without root, so a failure says to ask an admin.
 */
export async function runInstall(io: BrowserIo, args: string[] = [], deps: InstallDeps = {}): Promise<number> {
  const unknown = args.find((a) => a !== "--with-deps");
  if (unknown) throw new CliError(`browser install: unknown option "${unknown}". Use --with-deps to install the system libraries too.`, 2);
  const bin = await binary();
  io.out(`agent-browser is ready at ${bin}`);
  if (!args.includes("--with-deps")) return 0;
  ownerOnly(io.caller, "browser install --with-deps", "install-deps");
  if ((deps.platform ?? process.platform) !== "linux") throw new CliError("browser install --with-deps: only Linux needs system libraries; on this system run `claude-manager browser install`.", 2);
  const code = await (deps.runWithDeps ?? runAttached)(bin);
  if (code !== 0) throw new CliError(`browser install --with-deps: exit ${code}. Installing system libraries needs root or sudo. Run it as root, or ask an admin to run \`${bin} install --with-deps\`.`, 1, "server");
  io.out("Chrome and its system libraries are installed.");
  return 0;
}
