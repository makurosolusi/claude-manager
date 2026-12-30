// Updating from the dashboard on GitHub's own macOS, Ubuntu and Windows machines (.github/workflows/desktop.yml):
//   bun scripts/update.ci.ts      the seven cases of update.ci.cases.ts, one after the other
// It builds six releases of this source, three of them with a fault, serves them from this machine and lets the installed dashboard
// update to them. That is right only on a machine that is thrown away afterwards, so it refuses everywhere else. The evidence is
// left in $RUNNER_TEMP/update-ci. Exit: 0 when every case passed, else 1.
import { join } from "node:path";
import { apiPath, type ReleaseServer } from "./ci.release.serve.ts";
import { type Case, fresh } from "./install.ci.cases.ts";
import { type Machine, thisMachine } from "./install.ci.machine.ts";
import { type Built, evidence, type Place, trial } from "./install.ci.ts";
import { errorText } from "./desktop.ci.ts";
import { installBase, knows, type UpdateTrial } from "./update.ci.ask.ts";
import { type Key, KEYS, release } from "./update.ci.builds.ts";
import { CASES } from "./update.ci.cases.ts";
import { serverEnv, tellService, trialEnv } from "./update.ci.env.ts";

/** Under the limit of the workflow's step, which is under the job's. */
export const TRIAL_MS = 50 * 60_000;
const BEFORE_MS = 5 * 60_000;

/** The dashboard that the service runs must ask our server. Without this a case could be judged by a real release of github.com. */
async function asksUs(t: UpdateTrial): Promise<void> {
  await knows(t, "base").catch((e: Error) => {
    throw new Error(`the service's dashboard does not ask our release server, so no case can be tried: ${e.message}`);
  });
  if (!t.server.count(apiPath())) throw new Error("the service's dashboard names our release, but our server was never asked for it");
}

/** The first release is installed and asked before the others are built: when the dashboard cannot reach us, that is told early. */
async function prepare({ mac, server, work, folder }: Place): Promise<UpdateTrial> {
  const make = async (key: Key): Promise<Built> => {
    mac.say(`Building the release "${key}"`);
    const built = await release(mac, work, key);
    await server.add(`v${built.version}`, built.asset, Bun.file(built.program));
    return built;
  };
  const base = await make("base"), releases = { base } as Record<Key, Built>;
  const t: UpdateTrial = { mac, server, ...base, releases, env: trialEnv(mac, server.base), until: mac.now() + BEFORE_MS, notes: [] };
  try {
    await fresh(t);
    await tellService(mac, serverEnv(server.base));
    await installBase(t);
    await asksUs(t);
  } catch (e) {
    const wrong = errorText(e);
    await evidence(t, folder, { n: 0, name: "before the first case", expected: "the service's dashboard asks our release server", seconds: null, wrong }).catch((why: unknown) => mac.say(`Its evidence could not be kept: ${errorText(why)}`));
    throw e;
  }
  for (const key of KEYS) releases[key] ??= await make(key);
  return t;
}

export const main = (mac: Machine, o: { cases?: readonly Case<UpdateTrial>[]; serve?: () => ReleaseServer } = {}): Promise<number> =>
  trial(mac, { name: "update", limitMs: TRIAL_MS, cases: o.cases ?? CASES, serve: o.serve, prepare });

if (import.meta.main) process.exit(await main(thisMachine(join(process.env.RUNNER_TEMP ?? ".", "update-work"))));
