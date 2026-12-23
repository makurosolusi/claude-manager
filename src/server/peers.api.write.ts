import type { Database } from "bun:sqlite";
import { humanSender, openAndSend, postMessage, refreshDirectories, terminalSender } from "../peers/peers.chat.ts";
import type { LocalManager } from "../peers/peers.chat.types.ts";
import { attachmentFromBody, type SendFile } from "../peers/peers.files.ts";
import { ensureIdentity, renameDevice, setHiddenProjects } from "../peers/peers.identity.ts";
import { createInvite, inviteTrust, joinLink } from "../peers/peers.invite.ts";
import { writeAudit } from "../peers/peers.audit.ts";
import { findContact, getContact, type Contact } from "../peers/peers.contacts.ts";
import { effectivePerms, type Perms } from "../peers/peers.perms.ts";
import { acceptDevice, allowDevice, blockDevice, cancelInvite, unblockDevice, unlinkDevice } from "../peers/peers.link.ts";
import { getReview, messageSettings } from "../peers/peers.review.ts";
import { parseReviewId } from "../peers/peers.review.command.ts";
import { isDirect } from "../peers/peers.settings.ts";
import { ctxDir, registerDevice, RelayError, type PeersCtx } from "../peers/peers.relay.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { MAX_DEVICE_NAME, type DeviceView } from "./devices.store.ts";
import { verbDone } from "./peers.api.review.ts";
import { fail } from "./policy.api.ts";

// The POST verbs of /api/peers (peers.api.ts checks who may call): each goes through the same code as `claude-manager peers`.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const CREATED = 201;
const MAX_HIDDEN = 100;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const summary = (c: Contact) => ({ deviceId: c.deviceId, name: c.name, state: c.state });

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
const REQUIRED: Record<string, string[]> = { join: ["link"], name: ["name"], post: ["thread"], open: ["handle", "text"], block: ["device"], unblock: ["device"], unlink: ["device"], accept: ["device"], perms: ["device"], cancel: ["invite"] };
const MAIN_FIELD: Record<string, string> = { join: "link", name: "name", post: "text", open: "text", cancel: "invite" };

/** The grants a perms body names; null when a field has the wrong type or none is given. */
function grantsOf(body: Record<string, unknown>): Perms | null {
  const { directory, call, projects, deny, direct } = body;
  if (direct !== undefined && typeof direct !== "boolean") return null;
  const names = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((p) => typeof p === "string"));
  if ((directory !== undefined && typeof directory !== "boolean") || (call !== undefined && typeof call !== "boolean")) return null;
  if (!names(projects) || !names(deny)) return null;
  const grant: Perms = {
    ...(directory !== undefined && { directory }), ...(call !== undefined && { call }), ...(direct !== undefined && { direct }),
    ...(projects !== undefined && { projects: (projects as string[]).slice(0, MAX_HIDDEN) }), ...(deny !== undefined && { deny: (deny as string[]).slice(0, MAX_HIDDEN) }),
  };
  return Object.keys(grant).length ? grant : null;
}

/** The refusal of something a paired phone may not do. */
export const refusePhone = (error: string): Response => Response.json({ error, code: "phone_not_allowed" }, { status: FORBIDDEN });

/** Of the verbs a phone has, the ones that decide something: each leaves an audit row that names the phone. */
const PHONE_DECIDES: readonly string[] = ["invite", "cancel", "block", "unblock", "forward", "reject", "reject-block"];

/** The device a block, unblock or No with a block is about; undefined for another verb, or when it is no contact (any more). */
function blockTarget(db: Database, verb: string, body: Record<string, unknown>): Contact | undefined {
  if (verb === "reject-block") return getContact(db, parseReviewId(db, str(body.id)).device) ?? undefined;
  return (verb === "block" || verb === "unblock") && str(body.device).trim() ? findContact(db, str(body.device)) : undefined;
}

/** Why a phone may not send this body, else null: its invites are plain friend invites, and the owner's own devices it neither links, cancels nor blocks. */
function refusePhoneBody(db: Database, verb: string, body: unknown): Response | null {
  if (verb === "invite") {
    // An invite takes `mine` only today; any other field is refused too, so one added later cannot widen what a phone gives away.
    const plain = typeof body === "object" && body !== null && !Array.isArray(body) && Object.entries(body).every(([k, v]) => k === "mine" && v === false);
    return plain ? null : refusePhone("From your phone you can only invite a friend. Anything else works on your computer.");
  }
  const fields = (body ?? {}) as Record<string, unknown>;
  if (verb === "cancel") {
    const trust = inviteTrust(db, str(fields.invite));
    return trust !== null && trust !== "contact" ? refusePhone("This invite links your own devices. Cancel it on your computer.") : null;
  }
  const device = blockTarget(db, verb, fields);
  return device && device.trust !== "contact" ? refusePhone("This is one of your own devices. Block or unblock it on your computer.") : null;
}

/** Adds the audit row for what `phone` did, beside the row the decision itself writes. */
function auditPhone(db: Database, phone: DeviceView, verb: string, body: Record<string, unknown>): void {
  const ref = verb === "forward" || verb.startsWith("reject") ? parseReviewId(db, str(body.id)) : null;
  const device = ref?.device ?? (verb === "block" || verb === "unblock" ? findContact(db, str(body.device)).deviceId : undefined);
  writeAudit(db, { actor: "owner", action: `phone-${verb}`, device, msg: ref?.msg, thread: ref ? getReview(db, ref.device, ref.msg)?.threadId : undefined, detail: `by ${phone.id} ${cleanLine(phone.name, MAX_DEVICE_NAME)}` });
}

/** Runs `act`, the same code as on the computer, for a paired phone: refuses a body that asks for more than it may, and records which phone it was. */
export async function runForPhone(db: Database, phone: DeviceView, asked: string, body: unknown, act: () => Promise<Response> | Response): Promise<Response> {
  const fields = (body ?? {}) as Record<string, unknown>;
  const verb = verbDone(asked, fields);
  const refused = refusePhoneBody(db, verb, body);
  if (refused || !PHONE_DECIDES.includes(verb)) return refused ?? act();
  try {
    const res = await act();
    if (res.ok) auditPhone(db, phone, verb, fields);
    return res;
  } catch (err) {
    // The relay refused, but a block, an unblock and the No before it already stand on this device.
    if (err instanceof RelayError && verb !== "invite") auditPhone(db, phone, verb, fields);
    throw err;
  }
}

/** Runs one owner verb; `managers` are this device's own (for Call). */
export async function applyPeers(ctx: PeersCtx, db: Database, verb: string, body: Record<string, unknown>, managers: LocalManager[]): Promise<Response> {
  const missing = (REQUIRED[verb] ?? []).find((k) => !str(body[k]).trim());
  if (missing) return fail(BAD_REQUEST, `${missing} is required`);
  const text = str(body[MAIN_FIELD[verb] ?? "device"]);
  if (verb === "invite") return Response.json(await createInvite(ctx, db, body.mine === true ? "mine" : "contact"));
  if (verb === "join") return Response.json({ contact: await joinLink(ctx, db, text, { mine: body.mine === true }) });
  if (verb === "name") return rename(ctx, text);
  if (verb === "accept") return Response.json({ contact: summary(acceptDevice(db, text)) });
  if (verb === "cancel") return cancelInvite(db, text), Response.json({ cancelled: text });
  if (verb === "perms") {
    const grant = grantsOf(body);
    if (!grant) return fail(BAD_REQUEST, "give directory, call or direct (true/false), projects and/or deny (lists of names)");
    const c = allowDevice(db, text, grant);
    return Response.json({ contact: { ...summary(c), perms: { ...effectivePerms(c), direct: isDirect(messageSettings(db), c) } } });
  }
  if (verb === "hide") {
    const list = Array.isArray(body.projects) ? body.projects.filter((p): p is string => typeof p === "string").slice(0, MAX_HIDDEN) : null;
    if (!list) return fail(BAD_REQUEST, "projects must be a list of names");
    return Response.json({ hidden: (await setHiddenProjects(list, ctxDir(ctx))).hiddenProjects });
  }
  const me = await ensureIdentity(ctxDir(ctx));
  if (verb === "refresh") return Response.json({ stale: await refreshDirectories(ctx, db, terminalSender(me)) });
  if (verb === "post") {
    let file: SendFile | undefined;
    try {
      file = body.file === undefined ? undefined : attachmentFromBody(body.file);
    } catch (err) {
      return fail(BAD_REQUEST, (err as Error).message);
    }
    if (!text.trim() && !file) return fail(BAD_REQUEST, "text or file is required");
    const sent = await postMessage(ctx, db, str(body.thread), humanSender(me), text, file);
    return Response.json({ id: sent.id, notes: sent.notes });
  }
  if (verb === "open") {
    const r = await openAndSend(ctx, db, managers, humanSender(me), [str(body.handle)], text, str(body.title));
    return Response.json({ thread: r.thread.id, notes: r.notes }, { status: CREATED });
  }
  const act = verb === "block" ? blockDevice : verb === "unblock" ? unblockDevice : unlinkDevice;
  const r = await act(ctx, db, text);
  return Response.json({ contact: summary(r.contact), relay: r.relay });
}
