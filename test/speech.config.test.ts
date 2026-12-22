import { describe, expect, test } from "bun:test";
import { runConfig } from "../src/commands/config.command.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { findSetting } from "../src/control/config.settings.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS } from "../src/speech/speech.catalog.ts";
import { choiceOf, SPEECH_DEFAULTS, savedOrder, speechAuto, speechSettings } from "../src/speech/speech.config.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const cfg = (speech: unknown) => ({ speech }) as unknown as Config;

const none = () => undefined;

describe("speechSettings", () => {
  test("saved order: defaults when absent, empty or broken", () => {
    for (const raw of [undefined, {}, { listen: [], speak: "server" }, { listen: ["nope"], speak: [7] }]) expect(savedOrder(cfg(raw))).toEqual({ ...SPEECH_DEFAULTS });
  });
  test("auto missing reads as on: with no history every provider of a role, in the default order", () => {
    for (const raw of [undefined, {}, { auto: "yes" }]) expect(speechSettings(cfg(raw), none)).toEqual({ ...SPEECH_DEFAULTS, auto: true });
    expect(speechAuto(cfg(undefined))).toBe(true);
  });
  test("auto on ignores the saved list: speech.speak=[server] still yields server then OpenRouter", () => {
    expect(speechSettings(cfg({ speak: ["server"] }), none).speak).toEqual(["server", "openrouter"]);
    expect(savedOrder(cfg({ speak: ["server"] })).speak).toEqual(["server"]);
  });
  test("auto=false uses the saved lists; drops ids that can't do the role and duplicates", () => {
    expect(speechSettings(cfg({ auto: false, listen: ["openrouter", "server", "groq", "openrouter"], speak: ["openrouter", "groq"] }))).toEqual({ listen: ["openrouter", "groq"], speak: ["openrouter"], auto: false });
  });
  test("first choice goes first; Custom listens with a chosen model or as the first choice; Groq speaks only when chosen and in en/ar", () => {
    expect(speechSettings(cfg({ primary: { listen: "openrouter" } }), none, "id").listen).toEqual(["openrouter", "groq"]);
    expect(speechSettings(cfg({ primary: { listen: "server" } }), none, "id").listen).toEqual(["server", "groq", "openrouter"]);
    expect(speechSettings(cfg({ primary: { listen: "server" }, models: { listen: { server: "whisper-small" } } }), none, "id").listen).toEqual(["server", "groq", "openrouter"]);
    expect(speechSettings(cfg({ auto: false, listen: ["openrouter"], primary: { listen: "groq" } }), none, "id").listen).toEqual(["groq", "openrouter"]);
    expect(speechSettings(cfg(undefined), none, "en").speak).toEqual(["server", "openrouter"]);
    expect(speechSettings(cfg({ primary: { speak: "groq" } }), none, "id").speak).toEqual(["server", "openrouter"]);
    expect(speechSettings(cfg({ primary: { speak: "groq" } }), none, "en").speak).toEqual(["groq", "server", "openrouter"]);
    expect(speechSettings(cfg({ models: { speak: { groq: "canopylabs/orpheus-v1-english" } } }), none, "en").speak).toEqual(["server", "groq", "openrouter"]);
  });
  test("choiceOf: \"auto\", unknown ids and broken shapes read as automatic", () => {
    expect(choiceOf(cfg({ primary: { listen: "nope", speak: 7 }, models: { listen: { groq: "auto", openrouter: "x".repeat(200) } }, voices: "F1" }), "listen")).toEqual({ primary: null, models: {}, voices: {} });
    expect(choiceOf(cfg({ voices: { openrouter: "id-ID-Grant" } }), "speak")).toEqual({ primary: null, models: {}, voices: { openrouter: "id-ID-Grant", server: "F1" } });
  });
  test("new settings rows: owner-only, absent = automatic", () => {
    expect(findSetting("speech.primary.listen")).toMatchObject({ type: "text", nullable: true, default: null, ownerOnly: expect.any(String) });
    for (const key of ["speech.models.listen.server", "speech.models.speak.groq", "speech.voices.openrouter"]) expect(findSetting(key)).toMatchObject({ type: "text", default: "auto", ownerOnly: expect.any(String) });
    expect(findSetting("speech.customOpen")).toMatchObject({ type: "bool", default: false });
    expect(findSetting("speech.models.listen.groq")!.get(cfg({ models: { listen: { groq: "whisper-large-v3" } } }))).toBe("whisper-large-v3");
  });
  test("settings rows are owner-only (the owner's page may change them)", () => {
    for (const key of ["speech.listen", "speech.speak"]) expect(findSetting(key)).toMatchObject({ type: "list", ownerOnly: expect.any(String) });
    expect(findSetting("speech.auto")).toMatchObject({ type: "bool", default: true, applies: "now", ownerOnly: expect.any(String) });
  });
});

// Regression guard: withDefaults once dropped the nested `voice` field; `speech` must survive a load and other writes.
describe("persist", () => {
  const set = (key: string, value: string) => runConfig(["set", key, value], { out: () => {}, env: {} });
  test("the nested choice keys save through dotted paths and read back", async () => {
    expect(await set("speech.primary.listen", "openrouter")).toBe(0);
    expect(await set("speech.models.listen.groq", "whisper-large-v3")).toBe(0);
    expect(await set("speech.voices.openrouter", "id-ID-Grant")).toBe(0);
    const c = await loadConfig();
    expect(choiceOf(c, "listen")).toEqual({ primary: "openrouter", models: { groq: "whisper-large-v3" }, voices: {} });
    expect(choiceOf(c, "speak").voices.openrouter).toBe("id-ID-Grant");
  });
  test("speech.listen and speech.speak save and read back, and survive another write", async () => {
    expect(await set("speech.listen", "openrouter,groq")).toBe(0);
    expect(await set("speech.speak", "openrouter")).toBe(0);
    expect(await set("speech.auto", "false")).toBe(0);
    expect(speechSettings(await loadConfig())).toEqual({ listen: ["openrouter", "groq"], speak: ["openrouter"], auto: false });
    expect(await set("storePromptText", "false")).toBe(0);
    expect(speechSettings(await loadConfig())).toEqual({ listen: ["openrouter", "groq"], speak: ["openrouter"], auto: false });
  });
});

describe("keys", () => {
  test("every provider key is host-only, so agents can't read it", () => {
    for (const id of SPEECH_PROVIDER_IDS) expect(HOST_ONLY_SECRETS).toContain(SPEECH_PROVIDERS[id].keyName);
  });
});

describe("speechView", () => {
  const now = Date.UTC(2026, 11, 21);
  const at = new Date(now - 1000).toISOString();
  test("places, saved keys and status from the newest row", () => {
    const v = speechView(cfg({ auto: false, listen: ["openrouter", "groq"] }), (id) => (id !== "server" ? "print-a" : null), [
      { at, id: "groq", role: "listen", ok: false, cls: "rate", usd: null, until: new Date(now + 60_000).toISOString() },
      { at, id: "openrouter", role: "listen", ok: false, cls: "auth", usd: null },
    ], now);
    const by = Object.fromEntries(v.providers.map((p) => [p.id, p]));
    expect(by.groq).toMatchObject({ listen: 1, speak: null, keySaved: true, status: "limit", until: new Date(now + 60_000).toISOString(), keyUrl: "https://console.groq.com/keys" });
    expect(by.openrouter).toMatchObject({ listen: 0, speak: 1, status: "refused" });
    expect(by.server).toMatchObject({ listen: null, speak: 0, keySaved: false, status: "needs-key" });
    expect(v).toMatchObject({ listenReady: true, speakReady: false });
  });

  test("a refusal holds only for the key it was about: a newly saved key is ready", () => {
    const rows = [{ at, id: "groq" as const, role: "listen" as const, ok: false, cls: "auth" as const, usd: null, print: "old" }];
    const status = (print: string) => speechView(cfg({ listen: ["groq"] }), () => print, rows, now).providers.find((p) => p.id === "groq")!.status;
    expect(status("old")).toBe("refused");
    expect(status("new")).toBe("ready");
  });
});
