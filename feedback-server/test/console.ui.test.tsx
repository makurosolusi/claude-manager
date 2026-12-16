import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../console/src/App.tsx";
import { BulkBar } from "../console/src/components/BulkBar.tsx";
import { CleanPreviewView, CleanView } from "../console/src/components/CleanView.tsx";
import { importProblem, importSummary } from "../console/src/components/DataView.tsx";
import { IntakeBanner } from "../console/src/components/IntakeBanner.tsx";
import { buildPatch } from "../console/src/components/ItemDetail.tsx";
import { ItemsPanel } from "../console/src/components/ItemsPanel.tsx";
import { ItemsTable } from "../console/src/components/ItemsTable.tsx";
import { checkToken, Login } from "../console/src/components/Login.tsx";
import { ToastView } from "../console/src/components/Toasts.tsx";
import { bulk, trashWithUndo, type ToastInput } from "../console/src/lib/actions.ts";
import { ApiContext, ApiError, createApi, type Api } from "../console/src/lib/api.ts";
import { toMarkdown } from "../console/src/lib/format.ts";
import { exportPath, filterBody, listPath, toggle, toggleAll } from "../console/src/lib/query.ts";
import { clearToken, loadToken, saveToken, TOKEN_KEY } from "../console/src/lib/session.ts";
import { EMPTY_FILTER, type Item } from "../console/src/lib/types.ts";

// test-only fixtures
const item = (over: Partial<Item> = {}): Item => ({
  id: 7, kind: "bug", title: "doctor stops", status: "new", project: "demo", machine: "laptop", cmVersion: "3.22.1", os: "darwin", count: 2, labels: ["ui"],
  note: null, claimedBy: null, claimedAt: null, trashedAt: null, createdAt: Date.UTC(2026, 11, 1, 10, 30), updatedAt: Date.UTC(2026, 11, 2),
  groupId: null, category: null, priority: null, assignedTo: null, ...over,
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => {};

/** A fake Api that records calls and answers from a table keyed `METHOD path`. */
function fakeApi(answers: Record<string, unknown> = {}, fail?: Error): Api & { calls: { method: string; path: string; body?: unknown }[] } {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  return {
    calls,
    call: async <T,>(method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      if (fail) throw fail;
      return answers[`${method} ${path}`] as T;
    },
    text: async () => "",
    post: async <T,>() => ({}) as T,
  };
}

describe("login and the 401 flow", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };
  const realStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  afterEach(() => { if (realStorage) Object.defineProperty(globalThis, "sessionStorage", realStorage); else Reflect.deleteProperty(globalThis, "sessionStorage"); });
  const useStore = (s: ReturnType<typeof store>) => Object.defineProperty(globalThis, "sessionStorage", { value: s, configurable: true });

  test("the token is kept in sessionStorage under one key and cleared again", () => {
    const s = store();
    saveToken("tok-123", s);
    expect(loadToken(s)).toBe("tok-123");
    expect([...s.m.keys()]).toEqual([TOKEN_KEY]);
    clearToken(s);
    expect(loadToken(s)).toBeNull();
  });

  test("without a token the app shows the login form and no console", () => {
    useStore(store());
    const out = html(<App />);
    expect(out).toContain("Admin token");
    expect(out).toContain('type="password"');
    expect(out).not.toContain("Sign out");
  });

  test("with a stored token the app shows the console", () => {
    const s = store();
    saveToken("tok-123", s);
    useStore(s);
    const out = html(<App />);
    expect(out).toContain("Sign out");
    expect(out).toContain("Clean up");
    expect(out).not.toContain('type="password"');
  });

  test("the login form shows why the session ended", () => {
    expect(html(<Login onToken={noop} notice="The server did not accept the token. Sign in again." />)).toContain("did not accept the token");
  });

  test("a 401 calls onUnauthorized, throws ApiError, and every call sends Authorization", async () => {
    let signedOut = 0;
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ error: "missing or invalid token", code: "unauthorized" }), { status: 401 });
    }) as unknown as typeof fetch;
    const api = createApi({ token: () => "tok-123", onUnauthorized: () => { signedOut++; }, fetchFn });
    const err = await api.call("GET", "/v1/admin/items").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect(signedOut).toBe(1);
    expect(seen[0]?.headers.authorization).toBe("Bearer tok-123");
  });

  test("checkToken rejects a token the server refuses and accepts one it takes", async () => {
    const refuse = (async () => new Response(JSON.stringify({ error: "missing or invalid token" }), { status: 401 })) as unknown as typeof fetch;
    const accept = (async () => new Response(JSON.stringify({ state: "open", projects: [], message: "" }), { status: 200 })) as unknown as typeof fetch;
    await expect(checkToken("bad", refuse)).rejects.toThrow("missing or invalid token");
    await expect(checkToken("good", accept)).resolves.toBeUndefined();
  });
});

describe("list, selection and bulk", () => {
  test("rows render as text: a hostile title is escaped, never HTML", () => {
    const evil = item({ title: "<script>alert(1)</script>", labels: ['"><img src=x onerror=alert(2)>'] });
    const out = html(<ItemsTable items={[evil]} selected={new Set()} onToggle={noop} onToggleAll={noop} onOpen={noop} />);
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<img");
  });

  test("the table marks selected rows and shows an empty state", () => {
    const out = html(<ItemsTable items={[item({ id: 1 }), item({ id: 2 })]} selected={new Set([2])} onToggle={noop} onToggleAll={noop} onOpen={noop} />);
    expect(out.match(/checked=""/g)?.length).toBe(1);
    expect(out).toContain('data-state="selected"');
    expect(html(<ItemsTable items={[]} selected={new Set()} onToggle={noop} onToggleAll={noop} onOpen={noop} />)).toContain("Nothing here.");
  });

  test("the bulk bar shows only with a selection, with list or trash actions", () => {
    expect(html(<BulkBar count={0} mode="list" onRun={noop} onClear={noop} />)).toBe("");
    const list = html(<BulkBar count={3} mode="list" onRun={noop} onClear={noop} />);
    expect(list).toContain("3 selected");
    expect(list).toContain("Move to trash");
    expect(list).not.toContain("Delete forever");
    const trash = html(<BulkBar count={1} mode="trash" onRun={noop} onClear={noop} />);
    expect(trash).toContain("Restore");
    expect(trash).toContain("Delete forever");
  });

  test("the list view renders its filters (with a status filter); the trash view fixes the status", () => {
    const out = html(<ApiContext.Provider value={fakeApi()}><ItemsPanel mode="list" onOpen={noop} /></ApiContext.Provider>);
    expect(out).toContain('aria-label="Search"');
    expect(out).toContain("Newest first");
    expect(out).toContain('aria-label="Status"');
    expect(html(<ApiContext.Provider value={fakeApi()}><ItemsPanel mode="trash" onOpen={noop} /></ApiContext.Provider>)).not.toContain('aria-label="Status"');
  });

  test("selection helpers", () => {
    expect([...toggle(new Set([1]), 2)]).toEqual([1, 2]);
    expect([...toggle(new Set([1, 2]), 2)]).toEqual([1]);
    expect([...toggleAll(new Set([1]), [1, 2, 3])]).toEqual([1, 2, 3]);
    expect(toggleAll(new Set([1, 2]), [1, 2]).size).toBe(0);
  });

  test("the list path carries the filter, sort, limit and cursor; empty fields are left out", () => {
    const p = listPath({ filter: { ...EMPTY_FILTER, q: "crash", status: "new" }, sort: "count", order: "asc", cursor: "abc" });
    expect(p).toBe("/v1/admin/items?q=crash&status=new&sort=count&order=asc&limit=50&cursor=abc");
    expect(filterBody({ ...EMPTY_FILTER, olderThanDays: "30", kind: "bug" })).toEqual({ kind: "bug", olderThanDays: 30 });
    expect(exportPath({ ...EMPTY_FILTER, project: "demo" })).toBe("/v1/admin/export?project=demo");
  });

  test("bulk calls the endpoint with the ids and reports the count", async () => {
    const api = fakeApi({ "POST /v1/admin/items/bulk": { action: "status", affected: 2 } });
    const toasts: ToastInput[] = [];
    let reloads = 0;
    await bulk(api, { ids: [1, 2], action: "status", status: "done" }, (t) => toasts.push(t), () => { reloads++; });
    expect(api.calls[0]?.body).toEqual({ ids: [1, 2], action: "status", status: "done" });
    expect(toasts[0]?.text).toBe("Updated 2 items");
    expect(reloads).toBe(1);
  });
});

describe("trash with Undo", () => {
  test("trashing offers an Undo that restores the same ids and reloads", async () => {
    const api = fakeApi({ "POST /v1/admin/items/bulk": { action: "trash", affected: 2 }, "POST /v1/admin/items/restore": { restored: 2 } });
    const toasts: ToastInput[] = [];
    let reloads = 0;
    expect(await trashWithUndo(api, [4, 5], (t) => toasts.push(t), () => { reloads++; })).toBe(2);
    expect(api.calls[0]).toEqual({ method: "POST", path: "/v1/admin/items/bulk", body: { ids: [4, 5], action: "trash" } });
    expect(toasts[0]?.text).toBe("Moved 2 to the trash");
    expect(reloads).toBe(1);
    await toasts[0]?.undo?.();
    expect(api.calls[1]).toEqual({ method: "POST", path: "/v1/admin/items/restore", body: { ids: [4, 5] } });
    expect(reloads).toBe(2);
  });

  test("a failed trash shows an error toast and no Undo", async () => {
    const api = fakeApi({}, new ApiError(500, "internal error"));
    const toasts: ToastInput[] = [];
    expect(await trashWithUndo(api, [1], (t) => toasts.push(t), noop)).toBe(0);
    expect(toasts).toEqual([{ text: "internal error", tone: "error" }]);
  });

  test("the toast shows an Undo button only when it has an undo", () => {
    expect(html(<ToastView toast={{ text: "Moved 1 to the trash", undo: async () => {} }} onClose={noop} onError={noop} />)).toContain("Undo");
    expect(html(<ToastView toast={{ text: "Saved" }} onClose={noop} onError={noop} />)).not.toContain("Undo");
  });
});

describe("clean-up", () => {
  test("the preview shows the count and samples as text, with an apply button", () => {
    const out = html(<CleanPreviewView preview={{ dryRun: true, count: 45, samples: [item({ id: 1, title: "<b>old</b>" })] }} onApply={noop} />);
    expect(out).toContain("45 items would move to the trash.");
    expect(out).toContain("&lt;b&gt;old&lt;/b&gt;");
    expect(out).toContain("Move 45 to the trash");
    expect(out).toContain("and 44 more");
  });

  test("an empty preview cannot be applied", () => {
    const out = html(<CleanPreviewView preview={{ dryRun: true, count: 0, samples: [] }} onApply={noop} />);
    expect(out).toContain("Nothing matches.");
    expect(out).toContain("disabled");
  });

  test("the clean view starts with Preview disabled until a filter is set, and shows no preview", () => {
    const out = html(<ApiContext.Provider value={fakeApi()}><CleanView /></ApiContext.Provider>);
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Preview<\/button>/);
    expect(out).not.toContain("would move");
  });
});

describe("intake banner, copy and import", () => {
  test("the banner shows when intake is not open, and not when open or unknown", () => {
    const paused = { state: "paused" as const, projects: ["demo"], message: "Back soon" };
    const out = html(<IntakeBanner intake={paused} onOpen={noop} />);
    expect(out).toContain("Intake is paused for demo.");
    expect(out).toContain("Back soon");
    expect(html(<IntakeBanner intake={{ ...paused, state: "open" }} onOpen={noop} />)).toBe("");
    expect(html(<IntakeBanner intake={null} onOpen={noop} />)).toBe("");
  });

  test("Markdown copy holds the title, facts and body; the edit patch holds only what changed", () => {
    const full = item({ body: "steps to reproduce", note: "seen twice" });
    const md = toMarkdown(full);
    expect(md).toContain("# #7 doctor stops");
    expect(md).toContain("- labels: ui");
    expect(md).toContain("steps to reproduce");
    expect(md).toContain("Note: seen twice");
    const form = { title: "doctor stops", body: "steps to reproduce", status: "done", kind: "bug", labels: "ui, new", note: "seen twice" };
    expect(buildPatch(full, form)).toEqual({ status: "done", labels: ["ui", "new"] });
    expect(buildPatch(full, { ...form, status: "new", labels: "ui" })).toEqual({});
  });

  test("import checks emptiness, size and item count before sending", () => {
    expect(importProblem("  ")).toContain("Paste or choose");
    expect(importProblem(Array.from({ length: 1001 }, () => "{}").join("\n"))).toContain("Over 1000 items");
    expect(importProblem(Array.from({ length: 1000 }, () => "{}").join("\n"))).toBeNull();
    expect(importProblem("x".repeat(8 * 1024 * 1024 + 1))).toContain("8 MiB");
    expect(importSummary({ added: 3, skipped: 2, invalid: 1 })).toBe("3 added, 2 skipped, 1 invalid");
  });
});
