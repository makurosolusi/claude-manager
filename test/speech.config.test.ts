import { describe, expect, test } from "bun:test";
import { runConfig } from "../src/commands/config.command.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { findSetting } from "../src/control/config.settings.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { baseUrlRefusal } from "../src/speech/speech.address.ts";
import { providerBase, providerIds, SPEECH_PROVIDERS } from "../src/speech/speech.catalog.ts";
import { choiceOf, namesRetired, SPEECH_DEFAULTS, savedOrder, speechAuto, speechSettings } from "../src/speech/speech.config.ts";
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
  test("auto on ignores the saved list: speech.speak=[server] still yields server, OpenRouter, then OpenAI", () => {
    expect(speechSettings(cfg({ speak: ["server"] }), none).speak).toEqual(["server", "openrouter", "openai"]);
    expect(savedOrder(cfg({ speak: ["server"] })).speak).toEqual(["server"]);
  });
  test("this computer is last in the built-in order; a list the owner saved stays as saved", () => {
    process.env.CM_LOCAL_SPEECH = "on";
    try {
      expect(speechSettings(cfg({ auto: false, speak: ["openrouter"] })).listen).toEqual(["openrouter", "openai", "local"]);
      expect(speechSettings(cfg({ auto: false, speak: ["openrouter"] })).speak).toEqual(["openrouter"]);
      expect(savedOrder(cfg(undefined)).speak).toEqual(["server", "openrouter", "openai", "local"]);
      expect(speechSettings(cfg({ auto: false, listen: ["local", "openrouter"] })).listen).toEqual(["local", "openrouter"]);
    } finally { process.env.CM_LOCAL_SPEECH = "off"; }
  });
  test("auto=false uses the saved lists; drops ids that can't do the role and duplicates", () => {
    expect(speechSettings(cfg({ auto: false, listen: ["openrouter", "server", "openai", "openrouter"], speak: ["openrouter"] }))).toEqual({ listen: ["openrouter", "openai"], speak: ["openrouter"], auto: false });
  });
  test("first choice goes first; Custom listens with a chosen model or as the first choice", () => {
    expect(speechSettings(cfg({ primary: { listen: "openai" } }), none).listen).toEqual(["openai", "openrouter"]);
    expect(speechSettings(cfg({ primary: { listen: "server" } }), none).listen).toEqual(["server", "openrouter", "openai"]);
    expect(speechSettings(cfg({ models: { listen: { server: "whisper-small" } } }), none).listen).toEqual(["server", "openrouter", "openai"]);
    expect(speechSettings(cfg({ auto: false, listen: ["openrouter"], primary: { listen: "openai" } }), none).listen).toEqual(["openai", "openrouter"]);
    expect(speechSettings(cfg({ primary: { speak: "openai" } }), none).speak).toEqual(["openai", "server", "openrouter"]);
  });
  test("a stored Groq is dropped from every list and choice; what is left keeps its order", () => {
    const old = cfg({ auto: false, listen: ["groq", "openrouter"], speak: ["groq"], primary: { listen: "groq", speak: "groq" }, models: { listen: { groq: "whisper-large-v3", openrouter: "x" } }, voices: { groq: "troy" } });
    expect(speechSettings(old)).toEqual({ listen: ["openrouter"], speak: [...SPEECH_DEFAULTS.speak], auto: false });
    expect(choiceOf(old, "listen")).toEqual({ primary: null, models: { openrouter: "x" }, voices: {} });
    expect(choiceOf(old, "speak")).toMatchObject({ primary: null, voices: { server: "F1" } });
    expect(findSetting("speech.models.listen.groq")).toBeUndefined();
    expect([old, cfg({ voices: { groq: "troy" } }), cfg({ listen: ["openrouter"] }), cfg(undefined)].map(namesRetired)).toEqual([true, true, false, false]);
  });
  test("addresses: the default until the owner saves one; an unusable one reads as none, never as the default", () => {
    expect(providerBase("openai", cfg(undefined))).toBe("https://api.openai.com/v1");
    expect(providerBase("openrouter", cfg({ baseUrls: { openrouter: 7 } }))).toBe("https://openrouter.ai/api/v1");
    expect(providerBase("openai", cfg({ baseUrls: { openai: "http://127.0.0.1:9/v1/" } }))).toBe("http://127.0.0.1:9/v1");
    for (const bad of ["http://example.com/v1", "https://u:p@example.com", "nope"]) expect(providerBase("openai", cfg({ baseUrls: { openai: bad } }))).toBe("");
    expect(baseUrlRefusal("sk-pasted-in-the-wrong-field")).not.toContain("sk-pasted"); // the value is never repeated
  });
  test("choiceOf: \"auto\", unknown ids and broken shapes read as automatic", () => {
    expect(choiceOf(cfg({ primary: { listen: "nope", speak: 7 }, models: { listen: { openai: "auto", openrouter: "x".repeat(200) } }, voices: "F1" }), "listen")).toEqual({ primary: null, models: {}, voices: {} });
    expect(choiceOf(cfg({ voices: { openrouter: "id-ID-Grant" } }), "speak")).toEqual({ primary: null, models: {}, voices: { openrouter: "id-ID-Grant", server: "F1" } });
  });
  test("new settings rows: owner-only, absent = automatic", () => {
    expect(findSetting("speech.primary.listen")).toMatchObject({ type: "text", nullable: true, default: null, ownerOnly: expect.any(String) });
    for (const key of ["speech.models.listen.server", "speech.models.speak.openai", "speech.voices.openrouter"]) expect(findSetting(key)).toMatchObject({ type: "text", default: "auto", ownerOnly: expect.any(String) });
    expect(findSetting("speech.customOpen")).toMatchObject({ type: "bool", default: false });
    expect(findSetting("speech.models.listen.openai")!.get(cfg({ models: { listen: { openai: "whisper-1" } } }))).toBe("whisper-1");
    expect(findSetting("speech.baseUrls.openai")).toMatchObject({ type: "text", default: "https://api.openai.com/v1", ownerOnly: expect.any(String) });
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
    expect(await set("speech.models.listen.openai", "whisper-1")).toBe(0);
    expect(await set("speech.baseUrls.openai", "http://127.0.0.1:9/v1")).toBe(0);
    await expect(set("speech.baseUrls.openai", "http://example.com/v1")).rejects.toThrow("must be https");
    expect(providerBase("openai", await loadConfig())).toBe("http://127.0.0.1:9/v1");
    expect(await set("speech.voices.openrouter", "id-ID-Grant")).toBe(0);
    const c = await loadConfig();
    expect(choiceOf(c, "listen")).toEqual({ primary: "openrouter", models: { openai: "whisper-1" }, voices: {} });
    expect(choiceOf(c, "speak").voices.openrouter).toBe("id-ID-Grant");
  });
  test("speech.listen and speech.speak save and read back, and survive another write", async () => {
    expect(await set("speech.listen", "openrouter,openai")).toBe(0);
    expect(await set("speech.speak", "openrouter")).toBe(0);
    expect(await set("speech.auto", "false")).toBe(0);
    expect(speechSettings(await loadConfig())).toEqual({ listen: ["openrouter", "openai"], speak: ["openrouter"], auto: false });
    expect(await set("storePromptText", "false")).toBe(0);
    expect(speechSettings(await loadConfig())).toEqual({ listen: ["openrouter", "openai"], speak: ["openrouter"], auto: false });
  });
});

describe("keys", () => {
  test("every provider key is host-only, so agents can't read it", () => {
    for (const id of providerIds()) expect(HOST_ONLY_SECRETS).toContain(SPEECH_PROVIDERS[id].keyName!);
    expect(HOST_ONLY_SECRETS).toContain("speech-key-groq"); // still in the vault of an older install
  });
});

describe("speechView", () => {
  const now = Date.UTC(2026, 11, 21);
  const at = new Date(now - 1000).toISOString();
  test("places, saved keys and status from the newest row", () => {
    const v = speechView(cfg({ auto: false, listen: ["openrouter", "openai"], speak: ["server", "openrouter"] }), (id) => (id !== "server" ? "print-a" : null), [
      { at, id: "openai", role: "listen", ok: false, cls: "rate", usd: null, print: "print-a", until: new Date(now + 60_000).toISOString() },
      { at, id: "openrouter", role: "listen", ok: false, cls: "auth", usd: null, print: "print-a" },
    ], now);
    const by = Object.fromEntries(v.providers.map((p) => [p.id, p]));
    expect(by.openai).toMatchObject({ listen: 1, speak: null, keySaved: true, status: "limit", until: new Date(now + 60_000).toISOString(), keyUrl: "https://platform.openai.com/api-keys" });
    expect(by.openrouter).toMatchObject({ listen: 0, speak: 1, status: "refused" });
    expect(by.server).toMatchObject({ listen: null, speak: 0, keySaved: false, status: "needs-key" });
    expect(v).toMatchObject({ listenReady: true, speakReady: false });
  });

  test("a refusal holds only for the key it was about: a newly saved key is ready", () => {
    const rows = [{ at, id: "openai" as const, role: "listen" as const, ok: false, cls: "auth" as const, usd: null, print: "old" }];
    const status = (print: string) => speechView(cfg({ listen: ["openai"] }), () => print, rows, now).providers.find((p) => p.id === "openai")!.status;
    expect(status("old")).toBe("refused");
    expect(status("new")).toBe("ready");
  });
});
