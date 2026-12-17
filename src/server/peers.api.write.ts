import type { Database } from "bun:sqlite";
import { humanSender, openAndSend, postMessage, refreshDirectories, terminalSender } from "../peers/peers.chat.ts";
import type { LocalManager } from "../peers/peers.chat.types.ts";
import { ensureIdentity, renameDevice, setHiddenProjects } from "../peers/peers.identity.ts";
import { createInvite, joinLink } from "../peers/peers.invite.ts";
import { blockDevice, unblockDevice, unlinkDevice } from "../peers/peers.link.ts";
import { ctxDir, registerDevice, RelayError, type PeersCtx } from "../peers/peers.relay.ts";
import { fail } from "./policy.api.ts";

// The POST verbs of /api/peers (peers.api.ts checks who may call): each goes through the same code as `claude-manager peers`.

const BAD_REQUEST = 400;
const CREATED = 201;
const MAX_HIDDEN = 100;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Rename tells the relay too; a relay that is down only means it learns the name at the next register. */
async function rename(ctx: PeersCtx, name: string): Promise<Response> {
  const me = await renameDevice(name, ctxDir(ctx));
  try {
    await registerDevice(ctx);
  } catch (err) {
    if (!(err instanceof RelayError)) throw err;
  }
  return Response.json({ name: me.name });
}

/** The body fields each verb needs, and the one that carries its main text (default: the device a block, unblock or unlink names). */
const REQUIRED: Record<string, string[]> = { join: ["link"], name: ["name"], post: ["thread", "text"], open: ["handle", "text"], block: ["device"], unblock: ["device"], unlink: ["device"] };
const MAIN_FIELD: Record<string, string> = { join: "link", name: "name", post: "text", open: "text" };

/** Runs one owner verb; `managers` are this device's own (for Call). */
export async function applyPeers(ctx: PeersCtx, db: Database, verb: string, body: Record<string, unknown>, managers: LocalManager[]): Promise<Response> {
  const missing = (REQUIRED[verb] ?? []).find((k) => !str(body[k]).trim());
  if (missing) return fail(BAD_REQUEST, `${missing} is required`);
  const text = str(body[MAIN_FIELD[verb] ?? "device"]);
  if (verb === "invite") return Response.json(await createInvite(ctx, db, body.mine === true ? "mine" : "contact"));
  if (verb === "join") return Response.json({ contact: await joinLink(ctx, db, text, { mine: body.mine === true }) });
  if (verb === "name") return rename(ctx, text);
  if (verb === "hide") {
    const list = Array.isArray(body.projects) ? body.projects.filter((p): p is string => typeof p === "string").slice(0, MAX_HIDDEN) : null;
    if (!list) return fail(BAD_REQUEST, "projects must be a list of names");
    return Response.json({ hidden: (await setHiddenProjects(list, ctxDir(ctx))).hiddenProjects });
  }
  const me = await ensureIdentity(ctxDir(ctx));
  if (verb === "refresh") return Response.json({ stale: await refreshDirectories(ctx, db, terminalSender(me)) });
  if (verb === "post") {
    const sent = await postMessage(ctx, db, str(body.thread), humanSender(me), text);
    return Response.json({ id: sent.id, notes: sent.notes });
  }
  if (verb === "open") {
    const r = await openAndSend(ctx, db, managers, humanSender(me), [str(body.handle)], text, str(body.title));
    return Response.json({ thread: r.thread.id, notes: r.notes }, { status: CREATED });
  }
  const act = verb === "block" ? blockDevice : verb === "unblock" ? unblockDevice : unlinkDevice;
  const r = await act(ctx, db, text);
  return Response.json({ contact: { deviceId: r.contact.deviceId, name: r.contact.name }, relay: r.relay });
}
