import { getContact, wasUnlinked } from "../peers/peers.contacts.ts";
import { openPeersDb } from "../peers/peers.db.ts";
import { joinLink } from "../peers/peers.invite.ts";
import { parseLink } from "../peers/peers.invite.crypto.ts";
import type { PeersCtx } from "../peers/peers.relay.ts";
import { runSsh, type RunSsh } from "./nodes.ssh.ts";

// A node (a device added over ssh) becomes one of the owner's own contacts without any setup: the node makes a "mine" invite
// over ssh, this device joins it. Safe to repeat: a node already linked is left alone. A failure logs a warning and is
// tried again later (the node may be offline, or too old to know `peers`). Every attempt is kept in the `autolink:<node>` meta row.

const DEVICE_ID = /^[0-9A-HJKMNP-TV-Z]{16}$/;
/** One ssh call of the link (whoami, invite). */
export const LINK_CALL_MS = 20_000;
/** After a failure a node is tried again no sooner than this; each further failure doubles it, up to RETRY_MAX_MS (each try leaves a 24 h invite on the node). */
export const RETRY_MS = 10 * 60_000;
export const RETRY_MAX_MS = 6 * 3_600_000;

export interface AutoLinkDeps { ssh?: RunSsh; ctx?: PeersCtx; log: (line: string) => void; now?: () => number }
export interface AutoLinker { link(nodes: { name: string; alias: string }[]): Promise<void> }

/** Runs one remote `claude-manager` call and parses its JSON output; throws a short reason when it failed. */
async function remoteJson(ssh: RunSsh, alias: string, remote: string[]): Promise<Record<string, unknown>> {
  const r = await ssh(alias, remote, { timeoutMs: LINK_CALL_MS });
  if (r.code !== 0) throw new Error(r.timedOut ? "timed out" : (r.stderr.trim().split("\n")[0] || `exit ${r.code}`).slice(0, 200));
  try {
    return JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    throw new Error("answered something that is not JSON (an older claude-manager without `peers`?)");
  }
}

/** The last link attempt of a node, as the meta row `autolink:<node>` holds it (shown in Contacts). */
export interface AutoLinkStatus { at: number; ok: boolean; reason: string | null; retryAt: number | null }
export const autolinkKey = (node: string): string => `autolink:${node}`;

const writeStatus = (db: ReturnType<typeof openPeersDb>, node: string, s: AutoLinkStatus): void =>
  void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(autolinkKey(node), JSON.stringify(s));

/** The last attempt to link `node`, or null when none was made yet. */
export function autolinkStatus(db: ReturnType<typeof openPeersDb>, node: string): AutoLinkStatus | null {
  const r = db.query("SELECT value FROM meta WHERE key = ?").get(autolinkKey(node)) as { value: string } | null;
  return r ? (JSON.parse(r.value) as AutoLinkStatus) : null;
}

/** The linker: each node is linked once per success; failures are retried after RETRY_MS. Never throws. */
export function createAutoLinker(d: AutoLinkDeps): AutoLinker {
  const ssh = d.ssh ?? runSsh;
  const now = d.now ?? Date.now;
  const done = new Set<string>();
  const retryAt = new Map<string, number>();
  const failures = new Map<string, number>();
  let running = false;

  /** Links one node; returns why it is left alone (null: linked as the owner's device, now or before). */
  async function linkOne(db: ReturnType<typeof openPeersDb>, ctx: PeersCtx, alias: string): Promise<string | null> {
    const id = (await remoteJson(ssh, alias, ["peers", "whoami", "--json"])).deviceId;
    if (typeof id !== "string" || !DEVICE_ID.test(id)) throw new Error("did not report a device id");
    const known = getContact(db, id);
    if (known) return known.trust === "mine" ? null : "already linked as a friend, not as your device";
    if (wasUnlinked(db, id)) return "you unlinked it"; // the owner wants it left alone
    const link = (await remoteJson(ssh, alias, ["peers", "invite", "--mine", "--json"])).link;
    if (typeof link !== "string") throw new Error("did not make an invite");
    // The invite must come from the device that just named itself: a node must not slip in another device's code.
    if (parseLink(link)?.inviter !== id) throw new Error("its invite is from another device than the node itself: not joined");
    await joinLink(ctx, db, link, { mine: true }); // the inviter id was checked above: this is the owner's own node
    return null;
  }

  return {
    async link(nodes) {
      const due = nodes.filter((n) => !done.has(n.name) && (retryAt.get(n.name) ?? 0) <= now());
      if (running || due.length === 0) return;
      running = true;
      try {
        const ctx = d.ctx ?? {};
        const db = openPeersDb(ctx.dir);
        try {
          for (const n of due) {
            try {
              const left = await linkOne(db, ctx, n.alias);
              done.add(n.name);
              writeStatus(db, n.name, { at: now(), ok: left === null, reason: left, retryAt: null });
            } catch (err) {
              const tries = failures.get(n.name) ?? 0;
              failures.set(n.name, tries + 1);
              retryAt.set(n.name, now() + Math.min(RETRY_MS * 2 ** tries, RETRY_MAX_MS));
              writeStatus(db, n.name, { at: now(), ok: false, reason: (err as Error).message, retryAt: retryAt.get(n.name)! });
              d.log(`peers: could not link node ${n.name} as one of your devices (${(err as Error).message}); will try again later`);
            }
          }
        } finally {
          db.close();
        }
      } catch (err) {
        d.log(`peers: node auto-link failed: ${(err as Error).message}`);
      } finally {
        running = false;
      }
    },
  };
}
