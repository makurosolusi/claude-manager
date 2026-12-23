import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adoptText, EventRow, legacyText, VolumeRow } from "../src/web/components/settings.sounds.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { SOUND_EVENTS } from "../src/sounds/sounds.types.ts";
import { adoptSounds, EVENTS, getSounds, setSound, setVolume, testSound, uploadProblem, uploadSound, type SoundOption } from "../src/web/lib/sounds.api.ts";

// test-only fixtures
const available: SoundOption[] = [{ id: "app:chat", label: "Two quick notes", kind: "app" }, { id: "sys:glass", label: "Glass", kind: "system" }, { id: "custom:mine.mp3", label: "mine.mp3", kind: "custom" }];
const noop = () => {};
const row = (value: string | null, disabled = false) =>
  renderToStaticMarkup(createElement(EventRow, { id: "confirm", label: "Asks for confirmation", value, available, disabled, onPick: noop, onTest: noop }));

describe("sounds rows", () => {
  test("a labelled select with Off, system and your sounds, and a test button", () => {
    const out = row("sys:glass");
    expect(out).toMatch(/<label[^>]*for="[^"]+"[^>]*>Asks for confirmation<\/label>/);
    expect(out).toContain("<option value=\"\">Off</option>");
    expect([...out.matchAll(/<optgroup label="([^"]+)">/g)].map((m) => m[1])).toEqual(["claude-manager sounds", "System sounds", "Your sounds"]);
    expect(out).toContain('aria-label="Test sound: Asks for confirmation"');
    expect(out).toContain('data-spot="sound-confirm"');
  });

  test("every event has a row with a plain label", () => {
    expect(EVENTS.map((e) => e.id)).toEqual([...SOUND_EVENTS]);
    expect(new Set(EVENTS.map((e) => e.label)).size).toBe(SOUND_EVENTS.length);
  });

  test("Test is off while the event is Off, and everything is disabled when read-only", () => {
    expect(row(null)).toMatch(/<button[^>]*disabled[^>]*aria-label="Test sound/);
    expect(row("sys:glass", true)).toMatch(/<select[^>]*disabled/);
  });

  test("the volume slider is labelled and shows a percent", () => {
    const out = renderToStaticMarkup(createElement(VolumeRow, { volume: 0.7, disabled: false, onCommit: noop }));
    expect(out).toContain(">Volume</label>");
    expect(out).toContain('type="range"');
    expect(out).toContain('value="70"');
    expect(out).toContain("70 %");
  });

  test("the legacy notice names each file once", () => {
    const text = legacyText([{ event: "Notification", file: "/Users/a/confirm.mp3", index: 0 }, { event: "Stop", file: "end-turn.mp3", index: 0 }, { event: "Stop", file: "end-turn.mp3", index: 1 }]);
    expect(text).toBe("You already play sounds with your own hooks (confirm.mp3, end-turn.mp3). Use them here and remove the old hooks?");
  });
});

describe("adopt result text", () => {
  test("counts adopted and skipped hooks", () => {
    const a = { event: "Stop" as const, file: "e.mp3", id: "custom:e.mp3" };
    expect(adoptText({ adopted: [a, a], skipped: [{ event: "Stop", file: "x.mp3", reason: "r" }], backup: null })).toBe("Adopted 2 sounds; the old hooks were removed. 1 hook was left in place.");
    expect(adoptText({ adopted: [], skipped: [], backup: null })).toBe("Nothing was adopted.");
  });
});

test("the legacy notice shows only the file name of a Windows path", () => {
  expect(legacyText([{ event: "Stop", file: "C:\\Users\\a\\end-turn.wav", index: 0 }])).toContain("(end-turn.wav)");
});

describe("upload check", () => {
  test("accepts the four types and rejects others, empty and oversize files", () => {
    for (const n of ["a.mp3", "a.WAV", "a.aiff", "a.m4a"]) expect(uploadProblem({ name: n, size: 10 })).toBeNull();
    expect(uploadProblem({ name: "a.ogg", size: 10 })).toContain("mp3");
    expect(uploadProblem({ name: "a.mp3", size: 5 * 1024 * 1024 + 1 })).toContain("5 MB");
    expect(uploadProblem({ name: "a.mp3", size: 0 })).toContain("empty");
  });
});

describe("sounds client (mocked fetch)", () => {
  const real = globalThis.fetch;
  let calls: { url: string; init?: RequestInit }[] = [];
  const mock = (reply: (url: string) => Response) => {
    calls = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return reply(url); }) as typeof fetch;
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const session = (url: string) => (url === "/api/session" ? json({ write: true, token: "t0k" }) : null);
  afterEach(() => { globalThis.fetch = real; resetSession(); });

  test("writes go to the API with the token and the fixed shapes", async () => {
    mock((u) => session(u) ?? json({}));
    await setSound("turn_end", null);
    await setVolume(0.5);
    await testSound({ event: "confirm" });
    await adoptSounds();
    const sent = calls.filter((c) => c.url !== "/api/session");
    expect(sent.map((c) => `${c.init?.method} ${c.url}`)).toEqual(["PUT /api/sounds", "PUT /api/sounds", "POST /api/sounds/test", "POST /api/sounds/adopt"]);
    expect(sent[0]!.init!.body).toBe('{"event":"turn_end","sound":null}');
    expect(sent[1]!.init!.body).toBe('{"volume":0.5}');
    expect((sent[0]!.init!.headers as Record<string, string>)["X-CM-Token"]).toBe("t0k");
  });

  test("a failed write throws the server's message", async () => {
    mock((u) => session(u) ?? json({ error: "unknown sound" }, 400));
    await expect(setSound("confirm", "nope")).rejects.toMatchObject({ serverMessage: "unknown sound", status: 400 });
  });

  test("upload sends multipart with the token and returns the id; a failure throws", async () => {
    mock((u) => session(u) ?? json({ id: "custom:a.mp3" }));
    expect(await uploadSound(new File(["x"], "a.mp3"))).toEqual({ id: "custom:a.mp3" });
    const up = calls.find((c) => c.url === "/api/sounds/upload")!;
    expect(up.init!.body).toBeInstanceOf(FormData);
    expect((up.init!.headers as Record<string, string>)["X-CM-Token"]).toBe("t0k");
    mock((u) => session(u) ?? json({ error: "too large" }, 413));
    await expect(uploadSound(new File(["x"], "a.mp3"))).rejects.toMatchObject({ serverMessage: "too large" });
  });

  test("getSounds throws on a non-2xx", async () => {
    mock(() => new Response("no", { status: 500, statusText: "boom" }));
    await expect(getSounds()).rejects.toThrow("GET /api/sounds failed (500)");
  });
});
