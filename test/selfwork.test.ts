import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openDb } from "../src/db/db.schema.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { selfWorkBySession } from "../src/db/selfwork.repository.ts";
import { selfWorkModule, SELF_WORK_MAX_IDS } from "../src/server/selfwork.api.ts";
import { SelfWorkMeter } from "../src/web/components/selfwork.meter.tsx";
import { doingTheWork, selfWorkText, SELF_WORK_MIN, SELF_WORK_RATIO, type SelfWork } from "../src/web/lib/selfwork.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows.
useTempHome();
let db: Database;
let n = 0;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());
const calls = (session: string, name: string, count: number, agent: string | null = null) => {
  for (let i = 0; i < count; i++) db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, agent_id, ts, name) VALUES (?, 'm', ?, ?, '2026-11-10T00:00:00Z', ?)", [`u${n++}`, session, agent, name]);
};
const W = (o: Partial<SelfWork> = {}): SelfWork => ({ edit: 0, shell: 0, read: 0, dispatch: 0, other: 0, ...o });

describe("selfWorkBySession", () => {
  test("groups own calls by kind per session and ignores worker calls", () => {
    calls("s1", "Edit", 2); calls("s1", "MultiEdit", 1); calls("s1", "Bash", 3); calls("s1", "Grep", 4); calls("s1", "Task", 1); calls("s1", "TodoWrite", 2);
    calls("s1", "Edit", 9, "agent1"); calls("s2", "Read", 5);
    const out = selfWorkBySession(db, ["s1", "s2", "s3"]);
    expect(out.s1).toEqual(W({ edit: 3, shell: 3, read: 4, dispatch: 1, other: 2 }));
    expect(out.s2).toEqual(W({ read: 5 }));
    expect(out.s3).toEqual(W());
  });
  test("no ids runs no query and returns {}", () => expect(selfWorkBySession(db, [])).toEqual({}));
});

describe("GET /api/managers/self-work", () => {
  const get = (q: string) => selfWorkModule.read(db, new URL(`http://x/api/managers/self-work${q}`))! as Response;
  test("returns counts for the ids", async () => {
    calls("s1", "Write", 2);
    const res = get("?ids=s1,s2");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ s1: W({ edit: 2 }), s2: W() });
  });
  test("accepts exactly the cap and rejects one more with 400", () => {
    const ids = (k: number) => Array.from({ length: k }, (_, i) => `s${i}`).join(",");
    expect(get(`?ids=${ids(SELF_WORK_MAX_IDS)}`).status).toBe(200);
    expect(get(`?ids=${ids(SELF_WORK_MAX_IDS + 1)}`).status).toBe(400);
  });
  test("a bad id is a 400 with a message", async () => {
    for (const bad of ["a'b", "a b", "a%2Fb", "x".repeat(65)]) expect(get(`?ids=ok,${bad}`).status).toBe(400);
    expect((await get("?ids=a;b").json() as { error: string }).error).toContain("ids");
  });
  test("matches only its exact path and is read-only", () => {
    expect(selfWorkModule.matches("/api/managers/self-work")).toBe(true);
    expect(selfWorkModule.matches("/api/managers/abc")).toBe(false);
    expect(selfWorkModule.isWrite("POST", "/api/managers/self-work")).toBe(false);
  });
});

describe("doingTheWork threshold", () => {
  const cases: [string, SelfWork, boolean][] = [
    ["below the minimum", W({ edit: SELF_WORK_MIN - 1 }), false],
    ["at the minimum, no dispatches", W({ edit: 4, shell: SELF_WORK_MIN - 4 }), true],
    ["edit + shell counted together", W({ edit: 5, shell: 5 }), true],
    ["reads and other do not count", W({ read: 99, other: 99 }), false],
    ["exactly the ratio is not enough", W({ edit: SELF_WORK_RATIO * 2, dispatch: 2 }), false],
    ["just over the ratio", W({ edit: SELF_WORK_RATIO * 2 + 1, dispatch: 2 }), true],
    ["delegating enough", W({ edit: 12, shell: 8, dispatch: 4 }), false],
  ];
  for (const [name, w, want] of cases) test(name, () => expect(doingTheWork(w)).toBe(want));
});

describe("SelfWorkMeter", () => {
  const html = (w?: SelfWork) => renderToStaticMarkup(createElement(SelfWorkMeter, { work: w }));
  afterEach(() => setCurrentLang("en"));
  test("text and no badge when delegating", () => {
    const h = html(W({ edit: 12, shell: 8, read: 30, dispatch: 4 }));
    expect(h).toContain("Own work: 12 edits · 8 shell · 30 reads · 4 dispatches");
    expect(h).not.toContain("Doing the work itself");
  });
  test("amber badge with the tooltip when doing the work itself", () => {
    const h = html(W({ edit: 20, shell: 5, dispatch: 1 }));
    expect(h).toContain("Doing the work itself");
    expect(h).toContain("Managers should look, then delegate edits and long work.");
    expect(h).toContain("tone-warning");
  });
  test("singular wording and nothing before data loads", () => {
    expect(selfWorkText(W({ edit: 1, read: 1, dispatch: 1 }))).toBe("Own work: 1 edit · 1 read · 1 dispatch");
    expect(selfWorkText(W({ dispatch: 4 }))).toBe("Own work: 4 dispatches");
    expect(html(undefined)).toBe("");
  });
  test("no line at all when every part is 0", () => {
    expect(selfWorkText(W({ other: 7 }))).toBe("");
    expect(html(W({}))).toBe("");
  });
  test("in Indonesian the line, badge and tooltip are Indonesian and zeros are left out", () => {
    setCurrentLang("id");
    expect(selfWorkText(W({ edit: 12, shell: 8, read: 30, dispatch: 4 }))).toBe("Dikerjakan sendiri: 12 suntingan · 8 perintah · 30 bacaan · 4 tugas ke pembantu");
    expect(selfWorkText(W({ shell: 3 }))).toBe("Dikerjakan sendiri: 3 perintah");
    const h = html(W({ edit: 20, shell: 5, dispatch: 1 }));
    expect(h).toContain("Mengerjakannya sendiri");
    expect(h).toContain("Manager sebaiknya melihat");
    expect(h).not.toContain("Doing the work itself");
  });
});
