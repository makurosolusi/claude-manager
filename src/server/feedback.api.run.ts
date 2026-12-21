import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { isLoopbackUrl } from "../feedback/feedback.config.ts";
import { askText } from "../feedback/feedback.ask.ts";
import { fetchInbox, fetchItem, inboxAction, refreshNewCache } from "../feedback/feedback.inbox.ts";
import { readAsks, recordAsk } from "../feedback/feedback.links.ts";
import { placesOf } from "../feedback/feedback.owner.ts";
import { knownProjectKeys } from "../feedback/feedback.projects.ts";
import { urlToRemotes } from "../feedback/feedback.remotes.ts";
import { sendNow, testFeedback } from "../feedback/feedback.status.ts";
import { clearToken, saveToken } from "../feedback/feedback.tokens.ts";
import { INBOX_ACTIONS, type InboxAction } from "../feedback/feedback.types.ts";
import type { InboxItem, InboxRow, TestWhich } from "../feedback/feedback.view.types.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { withHost } from "./managers.api.ts";
import { call, routeIdAction } from "./managers.id.api.ts";
import { nodesApiDeps } from "./nodes.read.api.ts";
import { fail, STATUS } from "./policy.api.ts";

// What each Settings › Feedback route does (feedback.api.ts holds the guards and the routing). The reader token is only
// ever read here, in this process: the inbox routes answer items, never the token.

export type Route = "PUT token" | "DELETE token" | "POST test" | "POST send" | "POST url" | "GET inbox" | "POST inbox" | "GET item" | "POST ask";
const TASKS_MAX = 200; // the host verb's cap on uuids per call
type AskedTask = NonNullable<NonNullable<InboxRow["asked"]>["task"]>;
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

/** The task each asked report became, by message uuid. A host that is down only leaves the tasks out: the list never fails because of it. */
async function tasksOf(uuids: string[]): Promise<Map<string, AskedTask>> {
  const out = new Map<string, AskedTask>();
  if (!uuids.length) return out;
  try {
    const { items } = await call<{ items: { uuid: string; taskId: number; status: string; commits: string[] }[] }>({ verb: "tasks.byMessage", args: { uuids: uuids.slice(0, TASKS_MAX) } });
    for (const t of items) out.set(t.uuid, { id: t.taskId, status: t.status, commits: t.commits });
  } catch (err) {
    console.error(`feedback: looking up the tasks of asked reports failed: ${(err as Error).message}`);
  }
  return out;
}

/** Each report with where it belongs on this computer, and whether (and with what result) the owner asked a manager. */
async function enrich(items: InboxItem[]): Promise<InboxRow[]> {
  const places = placesOf([...new Set(items.map((i) => i.project))]);
  const asks = readAsks();
  const tasks = await tasksOf(items.flatMap((i) => (asks[i.id] ? [asks[i.id]!.uuid] : [])));
  return items.map((i) => {
    const a = asks[i.id];
    return { ...i, place: places[i.project] ?? null, asked: a ? { managerId: a.managerId, at: a.at, task: tasks.get(a.uuid) ?? null } : null };
  });
}

/** POST /api/feedback/ask: the report goes to its project's manager as the owner's own message (the Workspace send path, so it is filed as a request). */
async function ask(id: number, by: string): Promise<Response> {
  const detail = await fetchItem(id);
  const place = placesOf([detail.project])[detail.project];
  const managerId = place?.managerId;
  if (!managerId) return Response.json({ error: `No manager in ${place?.folder ?? "this project"}. Start one, then ask again.`, code: "no-manager", folder: place?.folder ?? null }, { status: STATUS.conflict });
  const uuid = crypto.randomUUID();
  await withHost(() => routeIdAction(`/api/managers/${managerId}/messages`, { text: askText(detail), uuid }, by, true), ensureHost, false);
  recordAsk(id, managerId, uuid);
  return Response.json({ managerId, managerName: place.managerName, uuid }, noStore);
}

export async function run(route: Route, url: URL, body: Record<string, unknown>, by = "loopback"): Promise<Response> {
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
    case "POST url": {
      const value = (await loadConfig()).feedbackUrl ?? null; // none saved: the remotes go back to the built-in default too
      if (value !== null && isLoopbackUrl(value)) return Response.json({ error: LOOPBACK_REFUSED, code: "loopback-url" }, { status: STATUS.badRequest });
      return Response.json({ results: await withNodes(async (db) => (db ? urlToRemotes({ db, ssh: nodesApiDeps.runSsh }, value) : [])) }, noStore);
    }
    case "GET inbox": {
      const status = url.searchParams.get("status") ?? undefined;
      const projects = knownProjectKeys();
      // No known project: an empty filter would mean "everything this token sees", the opposite of "this machine's projects".
      return Response.json({ items: projects.length ? await enrich(await fetchInbox({ status: status || undefined, projects })) : [] }, noStore);
    }
    case "GET item": {
      const id = Number(url.searchParams.get("id"));
      if (!Number.isInteger(id) || id < 1) return fail(STATUS.badRequest, "id: a whole number is required");
      return Response.json(await fetchItem(id), noStore);
    }
    case "POST ask": {
      if (!Number.isInteger(body.id) || (body.id as number) < 1) return fail(STATUS.badRequest, "id: a whole number is required");
      return ask(body.id as number, by);
    }
    case "POST inbox": {
      if (!Number.isInteger(body.id)) return fail(STATUS.badRequest, "id: a whole number is required");
      if (!(INBOX_ACTIONS as readonly string[]).includes(body.action as string)) return fail(STATUS.badRequest, `action: use ${INBOX_ACTIONS.join(", ")}`);
      if (body.note !== undefined && typeof body.note !== "string") return fail(STATUS.badRequest, "note must be text");
      const done = await inboxAction(body.id as number, body.action as InboxAction, body.note as string | undefined);
      void refreshNewCache().catch(() => undefined); // the badge drops now, not at the next 10-minute tick; a failed refresh keeps the old count
      return Response.json(done, noStore);
    }
  }
}
