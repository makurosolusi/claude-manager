import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import type { Command } from "../commands/command.types.ts";
import { callerOf } from "../control/control.caller.ts";
import { CHAT_USAGE, CHAT_VERBS, runChat } from "./peers.chat.command.ts";
import { listContacts } from "./peers.contacts.ts";
import { showId } from "./peers.crypto.ts";
import { openPeersDb } from "./peers.db.ts";
import { ensureIdentity, renameDevice, setHiddenProjects } from "./peers.identity.ts";
import { createInvite, joinLink } from "./peers.invite.ts";
import { acceptDevice, allowDevice, blockDevice, cancelInvite, unblockDevice, unlinkDevice } from "./peers.link.ts";
import { effectivePerms, type Perms } from "./peers.perms.ts";
import { registerDevice, RelayError, type PeersCtx } from "./peers.relay.ts";
import { REVIEW_USAGE, REVIEW_VERBS, runReview } from "./peers.review.command.ts";

// `claude-manager peers …`: link this device with another one through the feedback server's relay (nothing to set up).
// Linking, blocking and unlinking are the owner's: a manager session is refused here and by the policy hook.

const USAGE = `Usage: claude-manager peers <subcommand>

  peers whoami [--json]               This device's name and id.
  peers name <name>                   (owner only) Rename this device.
  peers list [--json]                 Linked devices.
  peers invite [--mine] [--json]      (owner only) Make a link valid 24 h, single use; --mine says the other device is yours.
  peers join <link> [--mine]          (owner only) Link with the device that made <link> (cm-link:...); --mine says it is yours.
  peers block <device>                (owner only) Stop messages from a linked device.
  peers unblock <device>              (owner only) Let it write again.
  peers unlink <device>               (owner only) Remove the link on both sides (also declines a friend request).
  peers accept <device>               (owner only) Accept a friend who joined with your invite; until then their messages are kept unopened.
  peers allow <device> [--directory] [--call] [--projects a,b] [--deny a,b]
                                      (owner only) Let a device see your managers (--directory), call them (--call), only for these projects;
                                      --deny keeps these projects from it (replaces the list; "" clears it). Every project is open by default.
  peers cancel <id>                   (owner only) Cancel an open invite by its id (shown in Inbox › People).
  peers hide [project...]             (owner only) Linked devices cannot see, call or message these projects (none = show all).
  <device> is its id, the start of its id, or its name.
${CHAT_USAGE}
${REVIEW_USAGE}
Needs the feedback server at version 0.6.0 or newer; the address is the one feedback already uses.`;

const OPTIONS = { json: { type: "boolean", default: false }, mine: { type: "boolean", default: false }, directory: { type: "boolean", default: false }, call: { type: "boolean", default: false }, projects: { type: "string" }, deny: { type: "string" } } as const;
const OWNER_VERBS = new Set(["name", "invite", "join", "block", "unblock", "unlink", "post", "hide", "accept", "allow", "cancel"]);
const VERBS = new Set(["whoami", "list", ...OWNER_VERBS, ...CHAT_VERBS, ...REVIEW_VERBS]);

const ownerOnly = (verb: string) => { if (callerOf().agent) throw new CliError(`peers ${verb} is owner-only: run it in your own terminal, not from a manager session`, 1, "conflict"); };
const one = (rest: string[], verb: string, what: string): string => rest[0] ?? (() => { throw new CliError(`peers ${verb}: expected ${what}\n${USAGE}`); })();

/** Turns "the server has no relay" into the sentence the owner needs; other errors keep their text. */
function explain(err: unknown): never {
  if (err instanceof RelayError && err.kind === "unsupported") throw new CliError("the feedback server is too old for manager chat: update it to version 0.6.0 or newer, then try again", 1, "conflict");
  if (err instanceof RelayError) throw new CliError(`peers: ${err.message}`, 1, err.kind === "unreachable" ? "server" : "conflict");
  throw err;
}

async function run(args: string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (!verb || verb === "help" || verb === "--help") return console.log(USAGE), 0;
  if (!VERBS.has(verb)) throw new CliError(`unknown peers subcommand "${verb}"\n${USAGE}`);
  if (OWNER_VERBS.has(verb)) ownerOnly(verb);
  if (CHAT_VERBS.has(verb)) return runChat(verb, rest);
  if (REVIEW_VERBS.has(verb)) return runReview(verb, rest);
  const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  const out = (data: unknown, text: string) => console.log(values.json ? JSON.stringify(data) : text);
  const ctx: PeersCtx = {};
  const me = await ensureIdentity();
  if (verb === "whoami") return out({ deviceId: me.deviceId, name: me.name }, `${me.name}  ${showId(me.deviceId)}`), 0;
  if (verb === "name") {
    const renamed = await renameDevice(one(positionals, verb, "<name>"));
    try {
      await registerDevice(ctx);
    } catch (err) {
      if (!(err instanceof RelayError)) throw err; // no relay now: it learns the new name at the next register (done again on a 401)
    }
    return out({ name: renamed.name }, `This device is now called ${renamed.name}.`), 0;
  }
  if (verb === "hide") {
    const hidden = (await setHiddenProjects(positionals)).hiddenProjects;
    return out({ hidden }, hidden.length ? `Linked devices no longer see: ${hidden.join(", ")}.` : "Linked devices see every project."), 0;
  }
  const db = openPeersDb();
  try {
    if (verb === "list") {
      const rows = listContacts(db);
      return out(rows, rows.length ? rows.map((c) => `${c.name}  ${showId(c.deviceId)}  ${c.trust}${c.blocked ? "  blocked" : ""}${c.state === "pending" ? "  pending (peers accept)" : ""}`).join("\n") : "No linked devices. `peers invite` makes a link for another device."), 0;
    }
    try {
      if (verb === "invite") {
        const r = await createInvite(ctx, db, values.mine ? "mine" : "contact");
        return out(r, `Give this link to the other device (valid until ${new Date(r.expiresAt).toLocaleString()}, works once):\n${r.link}\nThere it runs: claude-manager peers join ${r.link}`), 0;
      }
      if (verb === "join") {
        const c = await joinLink(ctx, db, one(positionals, verb, "<link>"), { mine: values.mine });
        return out(c, `Linked with ${c.name} (${showId(c.deviceId)}).`), 0;
      }
      if (verb === "accept") {
        const c = acceptDevice(db, one(positionals, verb, "<device>"));
        return out({ contact: { deviceId: c.deviceId, name: c.name, state: c.state } }, `Accepted ${c.name}: they see and may message your managers in every project you don't hide. They get automatic replies and can only talk; work needs your yes in Inbox. \`peers allow ${showId(c.deviceId)} --deny a,b\` keeps projects from them.`), 0;
      }
      if (verb === "cancel") {
        cancelInvite(db, one(positionals, verb, "<invite>"));
        return out({ cancelled: positionals[0] }, "Invite cancelled: anyone who joins with it is unlinked."), 0;
      }
      if (verb === "allow") {
        const list = (s: string) => s.split(",").map((p) => p.trim()).filter(Boolean);
        const grant: Perms = {
          ...(values.directory && { directory: true }), ...(values.call && { call: true }),
          ...(values.projects !== undefined && { projects: list(values.projects) }), ...(values.deny !== undefined && { deny: list(values.deny) }),
        };
        if (!Object.keys(grant).length) throw new CliError(`peers allow: give --directory, --call, --projects a,b and/or --deny a,b\n${USAGE}`);
        const c = allowDevice(db, one(positionals, verb, "<device>"), grant);
        const e = effectivePerms(c);
        const kept = e.deny.length ? `, except ${e.deny.join(", ")}` : "";
        return out({ contact: { deviceId: c.deviceId, name: c.name, perms: e } }, `${c.name} may now: directory ${e.directory ? "yes" : "no"}, call ${e.call ? "yes" : "no"}, projects ${e.projects ? e.projects.join(", ") || "none" : "all"}${kept}.`), 0;
      }
      const act = verb === "block" ? blockDevice : verb === "unblock" ? unblockDevice : unlinkDevice;
      const r = await act(ctx, db, one(positionals, verb, "<device>"));
      const past = { block: "Blocked", unblock: "Unblocked", unlink: "Unlinked" }[verb as "block"];
      return out(r, `${past} ${r.contact.name}.${r.relay === "local-only" ? " The relay could not be told now; this device ignores it either way." : ""}`), 0;
    } catch (err) {
      return explain(err);
    }
  } finally {
    db.close();
  }
}

export const peersCommand: Command = {
  name: "peers",
  summary: "Link this device with another one and chat between managers through the feedback server",
  usage: USAGE,
  run,
};
