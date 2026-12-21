import { describe, expect, test } from "bun:test";
import { voiceSwitch, WORDS_MAX_CHARS } from "../src/voice/voice.words.ts";

describe("voiceSwitch", () => {
  test.each([
    "Tolong bacakan hasilnya",
    "bacain dong",
    "pakai suara ya",
    "Pake suara aja",
    "gunakan TTS",
    "mode suara",
    "nyalakan suara",
    "Read it to me please",
    "can you read aloud the summary",
    "voice mode",
    "use voice",
  ])("on: %s", (text) => expect(voiceSwitch(text)).toBe("on"));

  test.each([
    "pakai teks saja",
    "gunakan text",
    "stop suara",
    "matikan suara",
    "tanpa suara ya",
    "jangan bacakan",
    "cukup teks",
    "text only please",
    "stop voice",
    "jangan pakai suara",
    "don't use voice",
  ])("off: %s", (text) => expect(voiceSwitch(text)).toBe("off"));

  test("off wins over on in one message", () => {
    expect(voiceSwitch("tadi bacakan, sekarang pakai teks")).toBe("off");
  });

  test("diam, stop and mute switch off only in a message of 4 words or fewer", () => {
    expect(voiceSwitch("diam")).toBe("off");
    expect(voiceSwitch("Stop!")).toBe("off");
    expect(voiceSwitch("mute dulu ya")).toBe("off");
    expect(voiceSwitch("stop the deploy on staging now")).toBeNull();
    expect(voiceSwitch("kenapa servernya diam saja dari tadi")).toBeNull();
  });

  test("quoted text, code and quoted lines are not his switch", () => {
    expect(voiceSwitch('fitur "voice mode" itu buat apa?')).toBeNull();
    expect(voiceSwitch("tulis `bacakan` di README")).toBeNull();
    expect(voiceSwitch("```\nread it to me\n```")).toBeNull();
    expect(voiceSwitch("> pakai suara\nini kata dia")).toBeNull();
  });

  test("a long message is a task, not a switch", () => {
    const long = `bacakan ${"x".repeat(WORDS_MAX_CHARS)}`;
    expect(voiceSwitch(long)).toBeNull();
  });

  test("ordinary messages and delivered prompts do not switch", () => {
    expect(voiceSwitch("deploy ke staging")).toBeNull();
    expect(voiceSwitch("")).toBeNull();
    expect(voiceSwitch("/compact voice mode")).toBeNull();
  });
});
