import { describe, expect, test } from "bun:test";
import { appendHistory, readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { makeBrainModule, type BrainHostCaller } from "../src/server/brain.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const BASE = "http://127.0.0.1:5757"; // test-only
const db = undefined as never; // the module never touches the database
const mod = makeBrainModule((async () => ({ ok: true })) as BrainHostCaller);
const get = async (path: string) => (await mod.read(db, new URL(`${BASE}${path}`)))!;

function seed(key: string, lines = 0) {
  writeBrain(key, emptyBrain(), readBrain(key).etag);
  for (let i = 0; i < lines; i++) appendHistory(key, { ts: `2026-11-28T00:00:${String(i).padStart(2, "0")}.000Z`, source: "owner", ops: [], inverse: [] });
}

describe("GET /api/brain limit, total and truncated", () => {
  test("the list reports total and truncated, and limit cuts it", async () => {
    for (const k of ["proj-a", "proj-b", "proj-c"]) seed(k);
    const all = (await (await get("/api/brain")).json()) as { items: unknown[]; total: number; truncated: boolean };
    expect(all).toMatchObject({ total: 3, truncated: false });
    expect(all.items).toHaveLength(3);
    const cut = (await (await get("/api/brain?limit=2")).json()) as { items: unknown[]; total: number; truncated: boolean };
    expect(cut.items).toHaveLength(2);
    expect(cut).toMatchObject({ total: 3, truncated: true });
  });

  test("limit is an integer 1-1000", async () => {
    for (const bad of ["0", "1001", "x", "1.5", "-1"]) expect([bad, (await get(`/api/brain?limit=${bad}`)).status]).toEqual([bad, 400]);
    expect((await get("/api/brain?limit=1000")).status).toBe(200);
  });
});

describe("GET /api/brain/:key/archive limit", () => {
  const rolled = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, text: `Old ${i}`, src: "model" as const, at: "2026-11-01T00:00:00.000Z", section: "risks" as const }));

  test("?limit counts archived notes: items are cut, total and truncated say what is left; 400 out of range", async () => {
    seed("proj-d");
    appendHistory("proj-d", { ts: "2026-11-28T00:00:01.000Z", source: "checkpoint", ops: [], inverse: [], rolled: rolled(3) });
    const all = (await (await get("/api/brain/proj-d/archive")).json()) as { items: unknown[]; total: number; truncated: boolean };
    expect(all).toMatchObject({ total: 3, truncated: false });
    expect(all.items).toHaveLength(3);
    const cut = (await (await get("/api/brain/proj-d/archive?limit=2")).json()) as { items: unknown[]; total: number; truncated: boolean };
    expect(cut.items).toHaveLength(2);
    expect(cut).toMatchObject({ total: 3, truncated: true });
    expect((await get("/api/brain/proj-d/archive?limit=10000")).status).toBe(200);
    for (const bad of ["0", "10001", "x"]) expect((await get(`/api/brain/proj-d/archive?limit=${bad}`)).status).toBe(400);
  });
});
