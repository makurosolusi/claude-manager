import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { applyConfig } from "../config/config.apply.ts";
import { appendEvent } from "../events/events.log.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import type { MarketStatus } from "./market.client.ts";
import type { MarketInstall } from "./market.installed.ts";

/**
 * What was already told to the owner (`revoked:<ref>@<version>`, `update:<ref>@<latest>`). A revocation disables the agent once:
 * if the owner re-enables it anyway, the next refresh must not disable it again, and an update is announced once per version.
 */
const seenPath = () => join(appDir(), "market", "announced.json");
const SEEN_MAX = 500;

async function readSeen(): Promise<string[]> {
  try {
    const v = await readJson<unknown>(seenPath());
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // a damaged list only means one repeated announcement; it is rewritten below
  }
}

export interface StatusOutcome {
  /** Local names disabled by this pass. */
  disabled: string[];
  /** One line per new announcement (event text without the template), for the notify command. */
  notices: string[];
}

/**
 * Acts on a refresh of one market for its `installs`: a revoked agent is disabled (once) with a `market.revoked` event, a
 * newer version gets one `market.update` event. Nothing is installed or updated here. The market's reason text is not put
 * in events (managers read them): the owner sees it on the Market page.
 */
export async function applyMarketStatus(host: string, installs: MarketInstall[], status: MarketStatus): Promise<StatusOutcome> {
  const seen = await readSeen();
  const fresh: string[] = [];
  const out: StatusOutcome = { disabled: [], notices: [] };
  const announce = async (key: string, kind: "market.revoked" | "market.update", text: string) => {
    if (seen.includes(key)) return false;
    fresh.push(key);
    await appendEvent(kind, null, text);
    out.notices.push(text);
    return true;
  };
  for (const r of status.revoked) {
    for (const i of installs.filter((x) => x.id === r.id && x.version === r.version)) {
      if (await announce(`revoked:${i.ref}@${i.version}`, "market.revoked", `${i.name} (${r.id}@${r.version}) was revoked by ${host}; it is disabled`)) out.disabled.push(i.name);
    }
  }
  for (const u of status.updates) {
    for (const i of installs.filter((x) => x.id === u.id && x.version === u.installed)) {
      await announce(`update:${i.ref}@${u.latest}`, "market.update", `${i.name}: ${u.latest} is available (installed ${u.installed})`);
    }
  }
  if (out.disabled.length) await applyConfig((c) => ({ ...c, disabledRoles: [...new Set([...c.disabledRoles, ...out.disabled])] }));
  if (fresh.length) {
    await mkdir(dirname(seenPath()), { recursive: true });
    await writeJson(seenPath(), [...seen, ...fresh].slice(-SEEN_MAX));
  }
  return out;
}
