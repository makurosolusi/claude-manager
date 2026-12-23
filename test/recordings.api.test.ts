import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CliError, REASON_STATUS } from "../src/cli.error.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import type { RecSteps } from "../src/notes/notes.rec.host.ts";
import { recordingsRoot, recStagingDir, saveSegmentText } from "../src/notes/notes.rec.store.ts";
import { REC_FIX_MAX, REC_PART_MAX_BYTES, type RecActive, type RecDetail } from "../src/notes/notes.rec.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { makeRecordingsModule, type RecHostCaller } from "../src/server/recordings.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5759; // only in the Origin header: nothing listens
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const db = undefined as never;
const MIME = "audio/webm;codecs=opus";

let dispose = () => {};
afterEach(() => { setPrivacy(false); dispose(); });

/** The module over a real in-process host; errors cross as the socket sends them. */
function setup(steps: RecSteps = {}) {
  const host = startNotes({ log: () => undefined, tasks: null, index: openNotesIndex({ path: join(ctx.app, "t.db") }), everyMs: 3_600_000, recordings: { free: () => null, ...steps } });
  dispose = host.dispose;
  const sent: string[] = [];
  const call = (async (verb: string, args: unknown) => {
    sent.push(verb);
    try {
      return await (host.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[verb]!(args, {});
    } catch (err) {
      if (err instanceof CliError) throw new HostCallError(err.message, REASON_STATUS[err.reason], err.code);
      throw err;
    }
  }) as RecHostCaller;
  return { mod: makeRecordingsModule(call), sent };
}
type Mod = ReturnType<typeof setup>["mod"];
interface Opts { json?: unknown; raw?: string | Uint8Array; headers?: Record<string, string>; agent?: boolean }
async function ask(mod: Mod, method: string, path: string, o: Opts = {}): Promise<{ status: number; body: any; res: Response }> {
  const body = o.raw !== undefined ? (o.raw as BodyInit) : method === "POST" ? JSON.stringify(o.json ?? {}) : undefined;
  const req = new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": o.raw === undefined ? "application/json" : MIME, ...o.headers }, body });
  if (o.agent) markActor(req, "manager:abc");
  const url = new URL(req.url);
  const res = (await (method === "GET" ? mod.read(db, url, req, RW) : mod.write(req, db, url.pathname, RW, PORT)))!;
  return { status: res.status, res, body: res.headers.get("content-type")?.startsWith("application/json") ? await res.clone().json() : null };
}
const start = async (mod: Mod, json: unknown = {}) => (await ask(mod, "POST", "/api/recordings", { json })).body as RecActive;
const part = (mod: Mod, note: string, q: string, raw: string | Uint8Array = "aa", o: Opts = {}) => ask(mod, "POST", `/api/recordings/${note}/parts?${q}`, { raw, ...o });
const P1 = "seg=1&part=1&at=1000&ms=3000";

describe("recording routes", () => {
  test("start, parts, state, detail, audio, delete", async () => {
    const { mod } = setup({ price: async () => ({ provider: "OpenRouter", usdPerHour: 0.04 }) });
    expect((await ask(mod, "GET", "/api/recordings/active")).body).toEqual({ active: null, price: { provider: "OpenRouter", usdPerHour: 0.04 } });
    const made = await ask(mod, "POST", "/api/recordings", { json: { title: " Standup " } });
    expect(made.status).toBe(201);
    const { note } = made.body as RecActive;
    expect(made.body).toMatchObject({ title: "Standup", project: "_global", state: "recording", seconds: 0, nextSeg: 1 });

    expect(await part(mod, note, P1)).toMatchObject({ status: 200, body: { ok: true, repeated: false, state: "recording", ended: null, seconds: 3 } });
    expect(await part(mod, note, P1)).toMatchObject({ status: 200, body: { ok: true, repeated: true } });
    expect(await part(mod, note, "seg=1&part=3&at=1000&ms=9000")).toMatchObject({ status: 409, body: { ok: false, why: "gap", expect: { seg: 1, part: 2 } } });
    expect(await part(mod, note, "seg=1&part=2&at=1000&ms=5000&cut=pause", "bbb")).toMatchObject({ status: 200 });
    expect((await ask(mod, "GET", "/api/recordings/active")).body.active).toMatchObject({ note, seconds: 5, nextSeg: 2 });

    expect((await ask(mod, "POST", `/api/recordings/${note}/state`, { json: { action: "pause" } })).body).toEqual({ state: "paused", ended: null });
    expect((await ask(mod, "POST", `/api/recordings/${note}/state`, { json: { action: "stop" } })).status).toBe(400);
    expect((await ask(mod, "DELETE", `/api/recordings/${note}/audio`))).toMatchObject({ status: 409, body: { code: "rec-active" } });
    expect((await ask(mod, "POST", `/api/recordings/${note}/state`, { json: { action: "finish" } })).body).toEqual({ state: "writing", ended: "owner" });

    const detail = (await ask(mod, "GET", `/api/recordings/${note}`)).body as RecDetail;
    expect(detail).toMatchObject({ seconds: 5, bytes: 5, usd: 0, price: { provider: "OpenRouter" }, recording: { note, segs: [{ mime: MIME, cut: "pause" }] } });
    appendFileSync(join(recordingsRoot(), note, "0001.webm"), "unfinished");
    const audio = await ask(mod, "GET", `/api/recordings/${note}/audio/1`);
    expect(audio.res.headers.get("content-type")).toBe(MIME);
    expect(audio.res.headers.get("cache-control")).toBe("no-store");
    expect(await audio.res.text()).toBe("aabbb"); // not the bytes rec.json does not count
    expect((await ask(mod, "GET", `/api/recordings/${note}/audio/2`)).status).toBe(404);

    expect((await ask(mod, "DELETE", `/api/recordings/${note}/audio`))).toMatchObject({ status: 200, body: { ok: true, freed: 15 } });
    expect((await ask(mod, "GET", `/api/recordings/${note}/audio/1`)).status).toBe(404);
    expect((await ask(mod, "POST", `/api/recordings/${note}/retry`, { json: { what: "text" } })).status).toBe(409);
  });

  test("refusals carry a code the page can act on", async () => {
    const { mod } = setup();
    const { note } = await start(mod);
    expect(await ask(mod, "POST", "/api/recordings")).toMatchObject({ status: 409, body: { code: "rec-active" } });
    await ask(mod, "POST", `/api/recordings/${note}/state`, { json: { action: "finish" } });
    expect(await ask(mod, "POST", `/api/recordings/${note}/state`, { json: { action: "resume" } })).toMatchObject({ status: 409, body: { code: "rec-over" } });
    expect(await part(mod, note, P1)).toMatchObject({ status: 409, body: { ok: false, why: "over" } });
    expect((await ask(mod, "GET", "/api/recordings/ffffffffffff")).status).toBe(404);
    dispose();
    const full = setup({ free: () => 1 });
    expect(await ask(full.mod, "POST", "/api/recordings")).toMatchObject({ status: 409, body: { code: "rec-disk" } });
  });

  test("a stopped host is a 503 without `why`, so the browser sends the part again", async () => {
    const mod = makeRecordingsModule((async () => { throw new HostDownError("not running"); }) as RecHostCaller);
    const r = await part(mod, "0123456789ab", P1);
    expect(r).toMatchObject({ status: 503 });
    expect(r.body.why).toBeUndefined();
  });

  test("an agent gets 409 on every route, before the host is asked or a body is kept", async () => {
    const { mod, sent } = setup();
    const { note } = await start(mod);
    sent.length = 0;
    const routes = [["GET", "/active"], ["GET", `/${note}`], ["GET", `/${note}/audio/1`], ["POST", ""], ["POST", `/${note}/parts?${P1}`], ["POST", `/${note}/state`], ["POST", `/${note}/retry`], ["POST", `/${note}/fix`], ["DELETE", `/${note}/audio`]] as const;
    for (const [method, path] of routes) expect([method, path, (await ask(mod, method, `/api/recordings${path}`, { agent: true })).status]).toEqual([method, path, 409]);
    expect(sent).toEqual([]);
    expect(existsSync(recStagingDir()) ? readdirSync(recStagingDir()) : []).toEqual([]);
  });

  test("privacy mode hides audio and full text; recording itself goes on", async () => {
    const { mod } = setup();
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD"; // test-only fake key
    const { note } = await start(mod, { title: `key ${secret}` });
    setPrivacy(true);
    expect((await part(mod, note, P1)).status).toBe(200);
    expect((await ask(mod, "GET", `/api/recordings/${note}`)).status).toBe(403);
    expect((await ask(mod, "GET", `/api/recordings/${note}/audio/1`)).status).toBe(403);
    const active = await ask(mod, "GET", "/api/recordings/active");
    expect(active.status).toBe(200);
    expect(active.body.active.note).toBe(note);
    expect(JSON.stringify(active.body)).not.toContain(secret);
  });

  test("the owner corrects a line and takes it back; not in privacy mode, not without text", async () => {
    const { mod, sent } = setup();
    const { note } = await start(mod);
    await part(mod, note, P1);
    const fix = (json: unknown) => ask(mod, "POST", `/api/recordings/${note}/fix`, { json });
    const seg = async () => ((await ask(mod, "GET", `/api/recordings/${note}`)).body as RecDetail).recording.segs[0]!;
    expect((await fix({ n: 1, text: "Friday" })).status).toBe(409);
    saveSegmentText(note, 1, 2, { state: "done", tries: 1, text: "Fryday", usd: 0 });
    expect(await fix({ n: 1, text: " Friday " })).toMatchObject({ status: 200, body: { ok: true, n: 1, fixed: "Friday" } });
    expect(await seg()).toMatchObject({ text: "Fryday", fixed: "Friday" });
    for (const bad of [{ n: 1 }, { n: 1, text: "" }, { n: 1, text: 5 }, { n: 1, text: "a".repeat(REC_FIX_MAX + 1) }, { n: "1", text: "x" }, { text: "x" }]) expect([bad, (await fix(bad)).status]).toEqual([bad, 400]);
    expect((await fix({ n: 2, text: "x" })).status).toBe(404);
    setPrivacy(true);
    sent.length = 0;
    expect((await fix({ n: 1, text: null })).status).toBe(403);
    expect(sent).toEqual([]);
    setPrivacy(false);
    expect((await fix({ n: 1, text: null })).body).toEqual({ ok: true, n: 1, fixed: null });
    expect(await seg()).not.toHaveProperty("fixed");
  });

  test("sizes, numbers and types are checked", async () => {
    const { mod } = setup();
    const { note } = await start(mod);
    expect((await part(mod, note, P1, new Uint8Array(REC_PART_MAX_BYTES + 1))).status).toBe(413);
    for (const q of ["", "seg=1&part=1&at=1000", "seg=0&part=1&at=1&ms=1", "seg=x&part=1&at=1&ms=1", "seg=1&part=1&at=1&ms=-5", `${P1}&cut=loud`]) expect([q, (await part(mod, note, q)).status]).toEqual([q, 400]);
    expect((await part(mod, note, P1, "<html>", { headers: { "content-type": "text/html" } })).status).toBe(400);
    expect((await ask(mod, "POST", "/api/recordings", { json: { title: 5 } })).status).toBe(400);
    expect((await part(mod, note, P1, new Uint8Array(REC_PART_MAX_BYTES))).status).toBe(200);
  });

  test("token, origin and read-only are checked like every write", async () => {
    const { mod, sent } = setup();
    for (const headers of [{ "x-cm-token": "no" }, { origin: "http://evil.example" }] as Record<string, string>[]) expect((await ask(mod, "POST", "/api/recordings", { headers })).status).toBe(403);
    expect((await ask(mod, "GET", "/api/recordings/active", { headers: { "x-cm-token": "no" } })).status).toBe(403);
    const req = new Request(`${BASE}/api/recordings`, { method: "POST", headers: { origin: BASE }, body: "{}" });
    expect((await mod.write(req, db, "/api/recordings", { readOnly: true, token: null }, PORT)).status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("a paired phone records through its own address", async () => {
    const { mod } = setup();
    const origin = "https://phone.example";
    const access = { origins: [origin] } as unknown as NonNullable<WriteSession["access"]>;
    const req = new Request(`${BASE}/api/recordings`, { method: "POST", headers: { origin, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
    expect((await mod.write(req, db, "/api/recordings", { ...RW, access }, PORT)).status).toBe(201);
  });

  test("the route table knows the writes and nothing else", () => {
    const N = "/api/recordings/0123456789ab";
    for (const [m, p] of [["POST", "/api/recordings"], ["POST", `${N}/parts`], ["POST", `${N}/state`], ["POST", `${N}/retry`], ["POST", `${N}/fix`], ["DELETE", `${N}/audio`]] as const) expect([m, p, isWriteRoute(m, p)]).toEqual([m, p, true]);
    for (const [m, p] of [["DELETE", N], ["POST", `${N}/audio`], ["DELETE", `${N}/audio/1`], ["PUT", N], ["POST", "/api/recordings/active"]] as const) expect([m, p, isWriteRoute(m, p)]).toEqual([m, p, false]);
  });
});
