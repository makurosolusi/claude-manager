// The trial releases of update.ci.ts: this source with a raised version, three of them with one small fault each. They are built in
// the checkout of a machine that is thrown away afterwards.
import { join } from "node:path";
import { type Machine, ROOT_DIR } from "./install.ci.machine.ts";
import { build, type Built } from "./install.ci.ts";

export type Key = "base" | "good" | "broken" | "dead" | "dying" | "good2";
/** The last part of each version, in the order they come out: each is newer than all before it. */
const PATCH_NUMBER: Record<Key, number> = { base: 0, good: 1, broken: 2, dead: 3, dying: 4, good2: 5 };
export const KEYS = Object.keys(PATCH_NUMBER) as Key[];
/** `next` for `build`: the next minor release after today's, and the ones that follow it. */
const versionOf = (key: Key) => (major: number, minor: number) => `${major}.${minor + 1}.${PATCH_NUMBER[key]}`;

/** What two of the broken ones write to the dashboard's log, so that it is seen that they really ran. */
export const DEAD_SAYS = "update trial: this version ends at its start", DYING_SAYS = "update trial: this version ends now";
const DYING_AFTER_MS = 20_000;

export interface Patch { file: string; find: string; put: string }
const START = "const crashGuard = startCrashGuard(readOnly);", LISTENS = "registerDashboard(server.port ?? port);", FOUND = "const body = HASHED.test(name) ?";
const COMMAND = "src/commands/dashboard.command.ts";
export const PATCHES: Partial<Record<Key, Patch>> = {
  broken: { file: "src/server/app.assets.ts", find: FOUND, put: 'const body = HASHED.test(name) && !name.endsWith(".js") ?' },
  dead: { file: COMMAND, find: START, put: `${START} console.error(${JSON.stringify(DEAD_SAYS)}); process.exit(1);` },
  dying: { file: COMMAND, find: LISTENS, put: `${LISTENS} setTimeout(() => { console.error(${JSON.stringify(DYING_SAYS)}); process.exit(1); }, ${DYING_AFTER_MS});` },
};

/** The text with the fault in it. A patch that does not fit would make a "broken" release that is not broken. */
export function patched(text: string, p: Patch): string {
  const times = text.split(p.find).length - 1;
  if (times !== 1) throw new Error(`${p.file} has the text to replace ${times} times, not once: ${p.find}`);
  return text.replace(p.find, () => p.put);
}

/** Builds one release into a folder of its own. Source and version are put back, also after a failed build: the next one starts from them. */
export async function release(mac: Machine, work: string, key: Key): Promise<Built> {
  const folder = join(work, key), patch = PATCHES[key];
  await mac.mkdir(folder);
  const before = await Promise.all(["package.json", ...(patch ? [patch.file] : [])].map(async (name) => {
    const path = join(ROOT_DIR, name), text = await mac.read(path);
    if (text === null) throw new Error(`${path} is not there`);
    return { path, text };
  }));
  try {
    if (patch) await mac.write(before[1]!.path, patched(before[1]!.text, patch));
    return await build(mac, folder, versionOf(key));
  } finally {
    for (const { path, text } of before) await mac.write(path, text);
  }
}
