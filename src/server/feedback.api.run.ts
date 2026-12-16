import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { isLoopbackUrl } from "../feedback/feedback.config.ts";
import { fetchInbox, inboxAction } from "../feedback/feedback.inbox.ts";
import { knownProjectKeys } from "../feedback/feedback.projects.ts";
import { urlToRemotes } from "../feedback/feedback.remotes.ts";
import { markDeliveredSeen, sendNow, testFeedback } from "../feedback/feedback.status.ts";
import { clearToken, saveToken } from "../feedback/feedback.tokens.ts";
import { INBOX_ACTIONS, type InboxAction } from "../feedback/feedback.types.ts";
import type { TestWhich } from "../feedback/feedback.view.types.ts";
import { nodesApiDeps } from "./nodes.read.api.ts";
import { fail, STATUS } from "./policy.api.ts";

// What each Settings › Feedback route does (feedback.api.ts holds the guards and the routing). The reader token is only
// ever read here, in this process: the inbox routes answer items, never the token.

export type Route = "PUT token" | "DELETE token" | "POST test" | "POST send" | "POST seen" | "POST url" | "GET inbox" | "POST inbox";
const TEST_KINDS: readonly string[] = ["url", "reader"];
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

/** Only the reader token is set by hand, so `which` may be absent or "reader". */
const readerKind = (which: unknown): boolean => which === undefined || which === "reader";

export async function run(route: Route, url: URL, body: Record<string, unknown>): Promise<Response> {
  switch (route) {
    case "PUT token": {
      if (!readerKind(body.which)) return fail(STATUS.badRequest, "which: only reader");
      if (typeof body.token !== "string") return fail(STATUS.badRequest, "token: required");
      await saveToken("reader", body.token);
      return Response.json({ saved: true });
    }
    case "DELETE token": {
      if (!readerKind(url.searchParams.get("which") ?? undefined)) return fail(STATUS.badRequest, "which: only reader");
      return Response.json({ removed: await clearToken("reader") });
    }
    case "POST test": {
      if (!TEST_KINDS.includes(body.which as string)) return fail(STATUS.badRequest, "which: use url or reader");
      if ((body.url !== undefined && typeof body.url !== "string") || (body.token !== undefined && typeof body.token !== "string")) return fail(STATUS.badRequest, "url and token must be text");
      return Response.json(await testFeedback(body.which as TestWhich, { url: body.url as string | undefined, token: body.token as string | undefined }), noStore);
    }
    case "POST send": return Response.json(await sendNow());
    case "POST seen": return markDeliveredSeen(), Response.json({ ok: true });
    case "POST url": {
      const value = (await loadConfig()).feedbackUrl ?? null; // none saved: the remotes go back to the built-in default too
      if (value !== null && isLoopbackUrl(value)) return Response.json({ error: LOOPBACK_REFUSED, code: "loopback-url" }, { status: STATUS.badRequest });
      return Response.json({ results: await withNodes(async (db) => (db ? urlToRemotes({ db, ssh: nodesApiDeps.runSsh }, value) : [])) }, noStore);
    }
    case "GET inbox": {
      const status = url.searchParams.get("status") ?? undefined;
      const projects = knownProjectKeys();
      // No known project: an empty filter would mean "everything this token sees", the opposite of "this machine's projects".
      return Response.json({ items: projects.length ? await fetchInbox({ status: status || undefined, projects }) : [] }, noStore);
    }
    case "POST inbox": {
      if (!Number.isInteger(body.id)) return fail(STATUS.badRequest, "id: a whole number is required");
      if (!(INBOX_ACTIONS as readonly string[]).includes(body.action as string)) return fail(STATUS.badRequest, `action: use ${INBOX_ACTIONS.join(", ")}`);
      if (body.note !== undefined && typeof body.note !== "string") return fail(STATUS.badRequest, "note must be text");
      return Response.json(await inboxAction(body.id as number, body.action as InboxAction, body.note as string | undefined), noStore);
    }
  }
}
