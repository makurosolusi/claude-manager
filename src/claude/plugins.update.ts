import { withConfigLock } from "../config/config.apply.ts";
import { type ActionOutcome, HTTP, INSTALL_TIMEOUT_MS, interpret, PluginError, type PluginService, readMarketplaces } from "./plugins.cli.ts";

// `claude plugin marketplace update <name> --json` (PLAN/18 §9). Add and remove are deferred: add brings in a new code
// source, remove uninstalls its plugins.

/** A marketplace name as the CLI argument: validated before it reaches argv (no leading `-`). */
export const MARKETPLACE_NAME_RE = /^\w[\w.-]{0,63}$/;
export const MARKETPLACE_OLD_CLI = "Updating a marketplace from here needs Claude Code 2.1.287 or newer for --json (run `claude update`)";

/** Updates one known marketplace through the CLI: 400 for a bad name, 404 when `known_marketplaces.json` doesn't list it. */
export async function updateMarketplace(svc: PluginService, name: unknown): Promise<ActionOutcome> {
  if (typeof name !== "string" || !MARKETPLACE_NAME_RE.test(name)) throw new PluginError(HTTP.badRequest, "name: expected a marketplace name");
  const known = await readMarketplaces(svc.deps.pluginsDir());
  if (!known.some((m) => m.name === name)) throw new PluginError(HTTP.notFound, `no known marketplace named ${name}`);
  const what = `plugin marketplace update ${name}`;
  return svc.exclusive({ action: "marketplace-update", id: name }, async (bin) => {
    const argv = [bin, "plugin", "marketplace", "update", name, "--json"];
    const res = await withConfigLock(() => svc.deps.runner(argv, { cwd: svc.deps.home(), timeoutMs: INSTALL_TIMEOUT_MS }));
    return interpret(what, res, INSTALL_TIMEOUT_MS, MARKETPLACE_OLD_CLI);
  });
}
