import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { loadConfig } from "../config/config.store.ts";
import { isLoopbackUrl } from "../feedback/feedback.config.ts";
import { adminToken, enrollSelf } from "../feedback/feedback.enroll.ts";
import { applyToRemotes, remoteTokens, urlToRemotes } from "../feedback/feedback.remotes.ts";
import { isDeviceRole, setRole } from "../feedback/feedback.roles.ts";
import { localView, markDeliveredSeen, sendNow, testFeedback } from "../feedback/feedback.status.ts";
import { clearToken, generateTokens, saveToken, type TokenWhich } from "../feedback/feedback.tokens.ts";
import type { FeedbackView, TestWhich } from "../feedback/feedback.view.types.ts";
import { allNodes } from "../nodes/nodes.service.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { nodesApiDeps } from "./nodes.read.api.ts";
import { fail, STATUS } from "./policy.api.ts";

// What each Settings › Feedback write does (feedback.api.ts checks who may call it first). No answer carries a token except
// Generate and Apply's new device line, shown once.

export type Route = "PUT token" | "DELETE token" | "POST test" | "POST send" | "POST seen" | "POST generate" | "POST apply" | "POST url" | "PUT role" | "POST enroll";

const TOKEN_KINDS: readonly string[] = ["device", "admin"];
const TEST_KINDS: readonly string[] = ["url", "device", "admin"];
const noStore = { headers: { "Cache-Control": "no-store" } };
const LOOPBACK_REFUSED = "This computer's feedback server is a localhost address; on a remote it would point at the remote itself. Save a public https address first.";

/** Runs `fn` with nodes.db, or null when this machine never registered a node. */
async function withNodes<T>(fn: (db: Database | null) => Promise<T>): Promise<T> {
  const db = nodesApiDeps.openDb(false);
  try {
    return await fn(db);
  } finally {
    db?.close();
  }
}

/** This computer's device name: its node name when it is a node, else its host name. */
const selfName = (): string => readRole()?.nodeName ?? hostname();

/** The full page view: this machine plus each remote's token and role. */
export async function feedbackView(): Promise<FeedbackView> {
  const [local, remotes] = await Promise.all([localView(), withNodes(remoteTokens)]);
  return { ...local, remotes };
}

/** Apply for every remote, or one (`only`), optionally enrolling it again; no nodes.db means no remotes. */
const apply = (opts: { only?: string; reenroll?: boolean } = {}) =>
  withNodes(async (db) => (db ? applyToRemotes({ db, ssh: nodesApiDeps.runSsh }, selfName(), opts) : { results: [], line: null }));

export async function run(route: Route, url: URL, body: Record<string, unknown>): Promise<Response> {
  switch (route) {
    case "PUT token": {
      if (!TOKEN_KINDS.includes(body.which as string)) return fail(STATUS.badRequest, "which: use device or admin");
      if (typeof body.token !== "string") return fail(STATUS.badRequest, "token: required");
      await saveToken(body.which as TokenWhich, body.token);
      return Response.json({ saved: true });
    }
    case "DELETE token": {
      const which = url.searchParams.get("which") ?? "";
      if (!TOKEN_KINDS.includes(which)) return fail(STATUS.badRequest, "which: use ?which=device or ?which=admin");
      return Response.json({ removed: await clearToken(which as TokenWhich) });
    }
    case "POST test": {
      if (!TEST_KINDS.includes(body.which as string)) return fail(STATUS.badRequest, "which: use url, device or admin");
      if ((body.url !== undefined && typeof body.url !== "string") || (body.token !== undefined && typeof body.token !== "string")) return fail(STATUS.badRequest, "url and token must be text");
      return Response.json(await testFeedback(body.which as TestWhich, { url: body.url as string | undefined, token: body.token as string | undefined }), noStore);
    }
    case "POST send": return Response.json(await sendNow());
    case "POST seen": return markDeliveredSeen(), Response.json({ ok: true });
    case "POST generate": {
      if (body.replace !== undefined && typeof body.replace !== "boolean") return fail(STATUS.badRequest, "replace: expected true or false");
      const remotes = await withNodes(async (db) => (db ? allNodes(db).map((n) => n.name) : []));
      return Response.json(await generateTokens({ self: selfName(), remotes, replace: body.replace === true }), noStore);
    }
    case "POST apply": return Response.json(await apply(), noStore);
    case "POST url": {
      const value = (await loadConfig()).feedbackUrl ?? null; // none saved: the remotes go back to the built-in default too
      if (value !== null && isLoopbackUrl(value)) return Response.json({ error: LOOPBACK_REFUSED, code: "loopback-url" }, { status: STATUS.badRequest });
      return Response.json({ results: await withNodes(async (db) => (db ? urlToRemotes({ db, ssh: nodesApiDeps.runSsh }, value) : [])) }, noStore);
    }
    case "PUT role": {
      if (typeof body.node !== "string" || !body.node) return fail(STATUS.badRequest, "node: the remote's name");
      if (!isDeviceRole(body.role)) return fail(STATUS.badRequest, "role: use admin or reporter");
      if (body.role === "admin") await adminToken(); // only an Admin can hand the admin token on
      const node = body.node, role = body.role;
      const saved = await withNodes(async (db) => (db ? (setRole(db, node, role), true) : false));
      if (!saved) return fail(STATUS.notFound, `unknown node ${JSON.stringify(node)}`);
      return Response.json({ node, role, ...(await apply({ only: node })) }, noStore);
    }
    case "POST enroll": {
      if (body.node === undefined) return Response.json(await enrollSelf(selfName()), noStore);
      if (typeof body.node !== "string" || !body.node) return fail(STATUS.badRequest, "node: the remote's name, or leave it out for this computer");
      await adminToken();
      return Response.json(await apply({ only: body.node, reenroll: true }), noStore);
    }
  }
}
