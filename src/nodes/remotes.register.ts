import type { Database } from "bun:sqlite";
import { immediate } from "./nodes.db.ts";
import { STATUS_TIMEOUT_MS, type NodesCtx } from "./nodes.service.ts";
import { lastLine } from "./nodes.supervisor.stream.ts";
import { dnsLabel } from "./remotes.label.ts";

// On the laptop: gives each remote a <label>.localhost name, unique among this laptop's remotes and kept in remotes.label, and
// registers it on the remote with `nodes label` (the remote only answers to labels it was told). The name address is used only
// after that call succeeded (remotes.localhostNames).

const DNS_LABEL_MAX = 63;

/** `dnsLabel(name)`, or with -2, -3, ... when another remote holds it (cut so the label stays at most 63 chars). */
export function uniqueLabel(db: Database, node: string, name: string): string {
  const taken = new Set(db.query<{ label: string }, [string]>("SELECT label FROM remotes WHERE label IS NOT NULL AND node<>?").all(node).map((r) => r.label));
  const base = dnsLabel(name);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const label = `${base.slice(0, DNS_LABEL_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(label)) return label;
  }
}

/** The remote's label: kept when it has one, a fresh unique one from its name when it has none or `rename` is set. */
function labelOf(db: Database, node: string, rename: boolean): string {
  return immediate(db, () => {
    const cur = db.query<{ label: string | null }, [string]>("SELECT label FROM remotes WHERE node=?").get(node)?.label ?? null;
    if (cur !== null && !rename) return cur;
    const label = uniqueLabel(db, node, node);
    db.run("UPDATE remotes SET label=? WHERE node=?", [label, node]);
    return label;
  });
}

/** Result of `registerLabel`: the remote's label, whether the remote accepted it, and why not. */
export interface LabelResult { label: string; ok: boolean; reason: string | null }

/**
 * Makes sure remote `node` has its label and registers it over `alias`; `supported` is what the last status said (false = an older
 * release without `nodes label`: no call). Stores whether the remote accepted it.
 */
export async function registerLabel(c: NodesCtx, node: string, alias: string, supported: boolean, rename = false): Promise<LabelResult> {
  const label = labelOf(c.db, node, rename);
  let reason: string | null = supported ? null : "the remote does not report localhostNames (older release)";
  if (supported) {
    const r = await c.ssh(alias, ["nodes", "label", label], { timeoutMs: STATUS_TIMEOUT_MS });
    if (r.code !== 0) reason = `nodes label on ${alias} failed (exit ${r.code}${r.timedOut ? ", timed out" : ""}): ${lastLine(r.stderr) || "no output"}`;
  }
  c.db.run("UPDATE remotes SET localhostNames=? WHERE node=?", [reason === null ? 1 : 0, node]);
  return { label, ok: reason === null, reason };
}
