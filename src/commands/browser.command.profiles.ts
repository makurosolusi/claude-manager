import { CliError } from "../cli.error.ts";
import { runDetection } from "../browser/browser.detect.ts";
import { ensureAgentBrowser } from "../browser/browser.install.ts";
import { listProfiles, noteProfile, removeProfile } from "../browser/browser.profiles.ts";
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
    await removeProfile(name);
    io.out(`Removed profile ${name} and its saved logins.`);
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

/** `browser install`: makes sure the pinned agent-browser is on this machine. */
export async function runInstall(io: BrowserIo): Promise<number> {
  io.out(`agent-browser is ready at ${await binary()}`);
  return 0;
}
