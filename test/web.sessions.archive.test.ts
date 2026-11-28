import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import {
  archiveDoneText, archiveFailure, archiveSessions, checkState, EMPTY_STAYS_ARCHIVED, forgetSessions, rangeIds, saveArchiveSetting, shownIds, splitUnarchive, toggleIds, unarchiveDoneText, unarchiveSessions,
} from "../src/web/lib/sessions.archive.ts";
import { groupByDay } from "../src/web/lib/sessions.day.ts";

// test-only fixtures: short ids standing in for session uuids
const ORDER = ["a", "b", "c", "d", "e"];
const set = (...ids: string[]) => new Set(ids);

describe("selection", () => {
  test("checkState reports all, some and none", () => {
    expect([checkState(ORDER, set()), checkState(ORDER, set("a")), checkState(ORDER, set(...ORDER)), checkState([], set("a"))]).toEqual(["none", "some", "all", "none"]);
  });

  test("toggleIds checks a partial group, unchecks a full one and honours an explicit state", () => {
    expect(toggleIds(set("a"), ["a", "b"])).toEqual(set("a", "b"));
    expect(toggleIds(set("a", "b"), ["a", "b"])).toEqual(set());
    expect(toggleIds(set("a", "b"), ["b"], true)).toEqual(set("a", "b"));
  });

  test("Shift-click selects the range in either direction and leaves other rows alone", () => {
    expect(rangeIds(set("z"), ORDER, "b", "d", true)).toEqual(set("z", "b", "c", "d"));
    expect(rangeIds(set(), ORDER, "d", "b", true)).toEqual(set("b", "c", "d"));
    expect(rangeIds(set(...ORDER), ORDER, "b", "c", false)).toEqual(set("a", "d", "e"));
  });

  test("a Shift-click without a usable anchor acts on the clicked row only", () => {
    expect(rangeIds(set(), ORDER, null, "c", true)).toEqual(set("c"));
    expect(rangeIds(set(), ORDER, "gone", "c", true)).toEqual(set("c"));
    expect(rangeIds(set(), ORDER, "a", "gone", true)).toEqual(set("gone"));
  });

  test("a day header selects exactly that day's rows, and unchecks them when all are on", () => {
    const row = (id: string, h: number) => ({ id, last_ts: new Date(2026, 10, h < 12 ? 28 : 27, h).toISOString(), cost_usd: 0, unpriced: 0 });
    const days = groupByDay([row("a", 9), row("b", 8), row("c", 18)], new Date(2026, 10, 28, 15).getTime());
    const ids = days.map((d) => d.rows.map((r) => r.id));
    expect(ids).toEqual([["a", "b"], ["c"]]);
    const on = toggleIds(set(), ids[0]!);
    expect(on).toEqual(set("a", "b"));
    expect(checkState(ids[1]!, on)).toBe("none");
    expect(toggleIds(on, ids[0]!)).toEqual(set());
  });

  test("bulk actions only see selected ids that are on screen, in screen order", () => {
    expect(shownIds(set("d", "a", "gone"), ORDER)).toEqual(["a", "d"]);
  });
});

type Call = { url: string; init: RequestInit };
const calls: Call[] = [];
const realFetch = globalThis.fetch;
let reply: () => Response = () => Response.json({});
beforeEach(() => {
  calls.length = 0;
  resetSession();
  reply = () => Response.json({ archived: 2, unarchived: 0, forgotten: 2, archiveEmptySessions: false, etag: "e2" });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return url === "/api/session" ? Response.json({ token: "tok", write: true }) : reply(); // test-only token
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
const writes = () => calls.filter((c) => c.url !== "/api/session");
const hdr = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];
const body = (c: Call) => JSON.parse(c.init.body as string);

describe("request builders", () => {
  test("archive, unarchive and forget send the method, path, write token and body the server expects", async () => {
    expect(await archiveSessions(["a", "b"])).toMatchObject({ archived: 2 });
    await unarchiveSessions(["c"]);
    await forgetSessions(["d", "e"]);
    const [arch, unarch, forget] = writes();
    expect([arch!.init.method, arch!.url, body(arch!)]).toEqual(["PUT", "/api/sessions/archive", { archive: ["a", "b"] }]);
    expect([unarch!.init.method, unarch!.url, body(unarch!)]).toEqual(["PUT", "/api/sessions/archive", { unarchive: ["c"] }]);
    expect([forget!.init.method, forget!.url, body(forget!)]).toEqual(["POST", "/api/sessions/forget", { ids: ["d", "e"], confirm: true }]);
    for (const c of writes()) expect([hdr(c, "X-CM-Token"), hdr(c, "Content-Type")]).toEqual(["tok", "application/json"]);
  });

  test("the settings PATCH carries the etag as If-Match", async () => {
    expect(await saveArchiveSetting(false, "E1")).toMatchObject({ archiveEmptySessions: false });
    const [patch] = writes();
    expect([patch!.init.method, patch!.url, hdr(patch!, "If-Match"), body(patch!)]).toEqual(["PATCH", "/api/sessions/settings", "E1", { archiveEmptySessions: false }]);
  });

  test("a rejected write throws ApiWriteError with the server's message", async () => {
    reply = () => Response.json({ error: "boom" }, { status: 400 });
    const err = await archiveSessions(["a"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiWriteError);
    expect([(err as ApiWriteError).status, (err as ApiWriteError).serverMessage]).toEqual([400, "boom"]);
  });
});

describe("failure mapping", () => {
  test("a forget 409 names the selected ids the server refused and says nothing was deleted", async () => {
    reply = () => Response.json({ error: "only archived sessions can be forgotten; not archived: s2, s9", ids: ["s2", "s9"] }, { status: 409 });
    const sent = ["s1", "s2", "s9"];
    const err = await forgetSessions(sent).catch((e: unknown) => e);
    const f = archiveFailure(err, sent);
    expect(f.notArchived).toEqual(["s2", "s9"]);
    expect(f.reload).toBe(false);
    expect(f.text).toBe("Nothing was deleted: 2 selected sessions aren't archived (s2, s9). Archive them first.");
  });

  test("a 409 for one id uses the singular and a long list is cut after five ids", () => {
    const one = new ApiWriteError("POST", "/api/sessions/forget", 409, "not archived: x1");
    expect(archiveFailure(one, ["x1", "x2"]).text).toBe("Nothing was deleted: 1 selected session isn't archived (x1). Archive them first.");
    const ids = Array.from({ length: 8 }, (_, i) => `id${i}`);
    const many = new ApiWriteError("POST", "/api/sessions/forget", 409, `not archived: ${ids.join(", ")}`);
    expect(archiveFailure(many, ids).text).toContain("(id0, id1, id2, id3, id4 and 3 more)");
  });

  test("a settings 412 asks for a reload; other errors pass the message through", () => {
    expect(archiveFailure(new ApiWriteError("PATCH", "/api/sessions/settings", 412, "etag mismatch"))).toMatchObject({ reload: true, notArchived: [] });
    expect(archiveFailure(new ApiWriteError("PUT", "/api/sessions/archive", 403, "read-only"))).toEqual({ text: "read-only", notArchived: [], reload: false });
    expect(archiveFailure(new Error("network down")).text).toBe("network down");
  });

  test("a forget 409 for empty sessions still starting says to wait, not to archive", () => {
    const err = new ApiWriteError("POST", "/api/sessions/forget", 409, "empty sessions active in the last 15 minutes may still be starting; archive them by hand first to forget them: e1");
    expect(archiveFailure(err, ["e1", "e2"])).toEqual({ text: "Nothing was deleted: 1 empty session (e1) was active in the last few minutes and may still be starting. Try again once it's idle.", notArchived: ["e1"], reload: false });
  });

  test("unarchive skips rows the empty rule keeps archived and says how many stayed", () => {
    const reason: Record<string, "manual" | "empty"> = { m1: "manual", m2: "manual", e1: "empty" };
    expect(splitUnarchive(["m1", "e1", "m2"], (id) => reason[id])).toEqual({ manual: ["m1", "m2"], empty: 1 });
    expect(splitUnarchive(["e1"], (id) => reason[id])).toEqual({ manual: [], empty: 1 });
    expect(unarchiveDoneText(2, 1)).toBe("Unarchived 2 sessions. 1 empty session stayed archived ('Archive empty sessions automatically' is on).");
    expect(unarchiveDoneText(1, 0)).toBe("Unarchived 1 session.");
    expect(EMPTY_STAYS_ARCHIVED).toBe("Empty sessions stay archived while 'Archive empty sessions automatically' is on");
  });

  test("done texts", () => {
    expect([archiveDoneText("Archived", 3), archiveDoneText("Unarchived", 1), archiveDoneText("Deleted", 2)]).toEqual(["Archived 3 sessions.", "Unarchived 1 session.", "Deleted 2 sessions."]);
  });
});
