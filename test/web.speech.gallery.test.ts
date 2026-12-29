import { afterEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { voiceCards } from "../src/web/lib/speech.gallery.ts";
import { previewVoice } from "../src/web/lib/speech.models.client.ts";
import { createPreviewPlayer, type AudioLike, type PreviewCard, type PreviewState } from "../src/web/lib/speech.preview.play.ts";
import { spoken } from "./fixtures/speech/here.fixture.ts";

test("voiceCards: every speaking voice in the model's own order, which stays when another one is picked", () => {
  const order = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];
  const [f2, m1] = [voiceCards(spoken("F2")), voiceCards(spoken("M1"))];
  expect([f2, m1].map((cs) => cs.map((c) => c.voice))).toEqual([order, order]);
  expect([f2, m1].map((cs) => cs.filter((c) => c.inUse).map((c) => c.name))).toEqual([["Female 2"], ["Male 1"]]);
  expect(f2[0]).toMatchObject({ name: "Female 1", gender: "female", id: "local" });
  expect(new Set(f2.map((c) => c.key)).size).toBe(10);
  expect(voiceCards({ ...spoken(), models: [], using: null })).toEqual([]);
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
/** Fakes the dashboard: the session, then `answer` for the preview route; records the preview bodies. */
function fakeDashboard(answer: () => Response): unknown[] {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/session") return Response.json({ token: "t" });
    expect(url).toBe("/api/speech/preview");
    expect(new Headers(init?.headers).get("X-CM-Token")).toBe("t");
    bodies.push(JSON.parse(String(init?.body)));
    return answer();
  }) as typeof fetch;
  return bodies;
}

describe("previewVoice", () => {
  test("sends only the voice, and reads cached, ms and usd", async () => {
    const bodies = fakeDashboard(() => new Response(new Uint8Array([1, 2]), { headers: { "x-speech-cached": "0", "x-speech-ms": "640", "x-speech-usd": "0" } }));
    const card = voiceCards(spoken())[0]!;
    const r = await previewVoice(card);
    expect(bodies).toEqual([{ voice: "F1" }]);
    expect(r).toMatchObject({ cached: false, ms: 640, usd: 0 });
    if ("url" in r) URL.revokeObjectURL(r.url);
  });

  test("a server cache hit, a 422 with its code, and no network", async () => {
    fakeDashboard(() => new Response(new Uint8Array([1]), { headers: { "x-speech-cached": "1", "x-speech-usd": "0" } }));
    expect(await previewVoice({ voice: "v" })).toMatchObject({ cached: true, usd: 0, ms: null });
    fakeDashboard(() => Response.json({ error: "The files are on their way.", code: "fetching" }, { status: 422 }));
    expect(await previewVoice({ voice: "v" })).toEqual({ error: "The files are on their way.", code: "fetching" });
    globalThis.fetch = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await previewVoice({ voice: "v" })).toEqual({ error: "The try did not reach the dashboard. Try again." });
  });
});

class FakeAudio implements AudioLike {
  src = "";
  currentTime = 0;
  plays: string[] = [];
  paused = 0;
  fail: Error | null = null;
  on: Record<string, () => void> = {};
  play = async () => { if (this.fail) throw this.fail; this.plays.push(this.src); };
  pause = () => { this.paused++; };
  addEventListener = (type: string, fn: () => void) => { this.on[type] = fn; };
}
const card = (key: string): PreviewCard => ({ key, id: "local", model: "m", voice: key, name: key, modelName: "M" });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createPreviewPlayer", () => {
  test("nothing plays or loads until play; one Audio element; a replay asks the server no more", async () => {
    const audios: FakeAudio[] = [];
    const asked: string[] = [];
    let state: PreviewState | null = null;
    const p = createPreviewPlayer({
      fetchVoice: async (b) => { asked.push(b.voice); return { url: `blob:${b.voice}`, cached: false, ms: 500, usd: 0.001 }; },
      makeAudio: () => { const a = new FakeAudio(); audios.push(a); return a; },
    }, (s) => { state = s; });
    expect(audios.length + asked.length).toBe(0);
    p.play(card("F1"));
    expect(p.state().loadingKey).toBe("F1");
    await tick();
    expect(p.state()).toMatchObject({ playingKey: "F1", loadingKey: null, last: { cached: false, usd: 0.001, ms: 500 } });
    p.play(card("M1"));
    await tick();
    audios[0]!.on.ended!();
    expect(state!.playingKey).toBeNull();
    p.play(card("F1"));
    await tick();
    expect(asked).toEqual(["F1", "M1"]);
    expect(audios.length).toBe(1);
    expect(audios[0]!.plays).toEqual(["blob:F1", "blob:M1", "blob:F1"]);
    expect(p.state().last).toMatchObject({ card: { key: "F1" }, cached: true, usd: 0 });
    p.play(card("F1")); // a second click on the one playing stops it
    expect(p.state().playingKey).toBeNull();
    p.dispose();
  });

  test("an error stays on its card; a newer click wins over a slower sample", async () => {
    let release: (() => void) | null = null;
    const p = createPreviewPlayer({
      fetchVoice: async (b) => {
        if (b.voice === "bad") return { error: "The files are on their way.", code: "fetching" };
        if (b.voice === "slow") await new Promise<void>((r) => { release = r; });
        return { url: `blob:${b.voice}`, cached: true, ms: 1, usd: 0 };
      },
      makeAudio: () => new FakeAudio(),
    }, () => {});
    p.play(card("bad"));
    await tick();
    expect(p.state()).toMatchObject({ playingKey: null, loadingKey: null, error: { key: "bad", message: "The files are on their way." } });
    p.play(card("slow"));
    p.play(card("fast"));
    await tick();
    release!();
    await tick();
    expect(p.state()).toMatchObject({ playingKey: "fast", error: null });
    p.dispose();
  });
});
