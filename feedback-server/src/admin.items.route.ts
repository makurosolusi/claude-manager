import type { Database } from "bun:sqlite";
import { CLEAN_SAMPLES, EXPORT_BATCH, IMPORT_MAX, IMPORT_MAX_BYTES } from "./config.ts";
import { fail, json, readCapped, readJson } from "./http.ts";
import { bulkItems, patchItem, restoreItems, trashMatches } from "./items.admin.store.ts";
import { importItems, splitImport } from "./items.import.ts";
import { decodeCursor, exportBatch, getAdminItem, listItems, previewMatches } from "./items.query.ts";
import { MergedSourceError, mergeItems } from "./items.merge.ts";
import { parseMerge } from "./validate.triage.ts";
import { parseBulk, parseClean, parseFilter, parseIds, parseItemPatch, parseListQuery } from "./validate.items.ts";
import type { Result } from "./validate.ts";

/** The path areas this router answers (the first segment after /v1/admin/). */
export const ITEM_AREAS = new Set(["items", "clean", "export", "import"]);

/** Runs `parse` on the JSON body, answering 400 on bad JSON or a bad shape. */
async function body<T>(req: Request, parse: (x: unknown) => Result<T>): Promise<{ value: T } | Response> {
  const raw = await readJson(req);
  if (!raw.ok) return raw.tooLarge ? fail(413, "body too large", "too-large") : fail(400, "body must be valid JSON", "bad-request");
  const p = parse(raw.value);
  return p.ok ? { value: p.value } : fail(400, p.error, "bad-request");
}

/** NDJSON of every matching item, read from the database a batch at a time so memory stays flat. */
function exportStream(db: Database, filter: Parameters<typeof exportBatch>[1]): Response {
  const enc = new TextEncoder();
  let after = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      const rows = exportBatch(db, filter, after, EXPORT_BATCH);
      if (!rows.length) return ctrl.close();
      after = rows[rows.length - 1]!.id;
      ctrl.enqueue(enc.encode(rows.map((r) => `${JSON.stringify(r)}\n`).join("")));
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "content-disposition": 'attachment; filename="feedback-export.ndjson"', "cache-control": "no-store" } });
}

/** Admin item routes (the caller has checked the admin token). `sub` is the path after /v1/admin/. Restoring a merged source answers 409. */
export async function adminItems(req: Request, sub: string[], db: Database): Promise<Response> {
  try {
    return await route(req, sub, db);
  } catch (e) {
    if (e instanceof MergedSourceError) return fail(409, e.message, "merged", { ids: e.ids });
    throw e;
  }
}

async function route(req: Request, sub: string[], db: Database): Promise<Response> {
  const [area, arg] = sub;
  const m = req.method;
  const params = Object.fromEntries(new URL(req.url).searchParams);
  if (area === "items" && m === "GET" && arg && /^\d+$/.test(arg)) {
    const item = getAdminItem(db, Number(arg));
    return item ? json(200, item, { "cache-control": "no-store" }) : fail(404, "not found", "not-found");
  }
  if (area === "items" && m === "GET" && !arg) {
    const q = parseListQuery(params);
    if (!q.ok) return fail(400, q.error, "bad-request");
    const after = q.value.cursor ? decodeCursor(q.value.cursor, q.value) : null;
    if (q.value.cursor && !after) return fail(400, "cursor is not valid for this sort and order", "bad-request");
    return json(200, listItems(db, q.value, after), { "cache-control": "no-store" });
  }
  if (area === "items" && m === "POST" && arg === "bulk") {
    const b = await body(req, parseBulk);
    return b instanceof Response ? b : json(200, { action: b.value.action, affected: bulkItems(db, b.value) });
  }
  if (area === "items" && m === "POST" && arg === "merge") {
    const b = await body(req, parseMerge);
    if (b instanceof Response) return b;
    const r = mergeItems(db, b.value.into, b.value.ids);
    return r.ok ? json(200, { merged: r.merged, count: r.count, item: getAdminItem(db, b.value.into) }) : fail(r.code === "not-found" ? 404 : 409, r.error, r.code);
  }
  if (area === "items" && m === "POST" && arg === "restore") {
    const b = await body(req, (x) => parseIds((x as { ids?: unknown } | null)?.ids));
    return b instanceof Response ? b : json(200, { restored: restoreItems(db, b.value) });
  }
  if (area === "items" && m === "PATCH" && arg) {
    const id = /^\d+$/.test(arg) ? Number(arg) : 0;
    const b = await body(req, parseItemPatch);
    if (b instanceof Response) return b;
    return id && patchItem(db, id, b.value) ? json(200, getAdminItem(db, id)) : fail(404, "not found", "not-found");
  }
  if (area === "clean" && m === "POST" && !arg) {
    const b = await body(req, parseClean);
    if (b instanceof Response) return b;
    if (b.value.dryRun) return json(200, { dryRun: true, ...previewMatches(db, b.value.filter, CLEAN_SAMPLES) });
    return json(200, { dryRun: false, trashed: trashMatches(db, b.value.filter) });
  }
  if (area === "export" && m === "GET" && !arg) {
    const f = parseFilter(params);
    return f.ok ? exportStream(db, f.value) : fail(400, f.error, "bad-request");
  }
  if (area === "import" && m === "POST" && !arg) {
    const text = await readCapped(req, IMPORT_MAX_BYTES);
    if (text === null) return fail(413, "import body too large", "too-large");
    const entries = splitImport(text);
    if (!entries) return fail(400, "body must be a JSON array or one JSON object per line", "bad-request");
    if (entries.length > IMPORT_MAX) return fail(413, `import is capped at ${IMPORT_MAX} items`, "too-many");
    return json(200, importItems(db, entries));
  }
  return fail(404, "not found", "not-found");
}
