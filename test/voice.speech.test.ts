import { describe, expect, test } from "bun:test";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { cleanForSpeech, spokenSummary, splitSentences, SPEECH_MAX_CHARS } from "../src/voice/voice.speech.ts";
import type { VoiceItem } from "../src/voice/voice.types.ts";

const item = (over: Partial<VoiceItem> = {}): VoiceItem => ({ key: "k", kind: "done", who: "Mgr", text: "Tests passed.", at: 0, ...over });
const envelope = (structured: unknown, cost = 0.003) => JSON.stringify({ structured_output: structured, total_cost_usd: cost, is_error: false });
const runOk = (speech: string, seen: string[] = []): OneshotRun => async (_argv, o) => {
  seen.push(o.stdin);
  return { code: 0, stdout: envelope({ speech }), stderr: "" };
};
const opts = (run: OneshotRun) => ({ model: "haiku", claudeBin: "claude", run });

describe("cleanForSpeech", () => {
  test("drops links, paths, hex ids, report ids and code", () => {
    const out = cleanForSpeech("See https://x.io/a?b=1 and /Users/bip/Projects/app/src/a.ts, commit 3f9a1c7d2e (r-ab12cd) `rm -rf x` done.");
    expect(out).toBe("See and, commit done.");
    expect(out).not.toMatch(/https|Users|3f9a|r-ab12|rm -rf/);
  });
  test("masks a credential and keeps ordinary hyphenated words", () => {
    const out = cleanForSpeech("key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 re-check later");
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).toContain("re-check");
  });
  test("caps the length, cutting at a sentence end", () => {
    const long = "Kalimat satu yang cukup panjang. ".repeat(40);
    const out = cleanForSpeech(long);
    expect(out.length).toBeLessThanOrEqual(SPEECH_MAX_CHARS);
    expect(out.endsWith(".")).toBe(true);
  });
});

describe("splitSentences", () => {
  test("splits on end marks and drops empty parts", () => {
    expect(splitSentences("Satu. Dua! Tiga? ... Empat")).toEqual(["Satu.", "Dua!", "Tiga?", "Empat"]);
    expect(splitSentences("  ")).toEqual([]);
  });
});

describe("spokenSummary", () => {
  test("uses the model's speech, cleaned, and reports the cost", async () => {
    const seen: string[] = [];
    const r = await spokenSummary([item()], "id", opts(runOk("Selesai. Lihat https://a.b/c sekarang.", seen)));
    expect(r.via).toBe("model");
    expect(r.text).toBe("Selesai. Lihat sekarang.");
    expect(r.costUsd).toBe(0.003);
    expect(seen[0]).toContain("[done] Mgr: Tests passed.");
  });
  test("masks a vault-looking value before it reaches the model", async () => {
    const seen: string[] = [];
    await spokenSummary([item({ text: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB leaked" })], "en", opts(runOk("ok", seen)));
    expect(seen[0]).not.toContain("ghp_abcdefghijklmnop");
  });
  test("falls back to the template when the model fails, in the owner's language", async () => {
    const fail: OneshotRun = async () => ({ code: 1, stdout: "", stderr: "down" });
    const id = await spokenSummary([item({ kind: "ask", text: "Boleh deploy?\nlanjut" })], "id", opts(fail));
    expect(id.via).toBe("template");
    expect(id.text).toBe("Butuh jawabanmu dari Mgr: Boleh deploy?");
    const en = await spokenSummary([item(), item({ kind: "alert", text: "Build failed" })], "en", opts(fail));
    expect(en.text).toBe("Problem at Mgr: Build failed. Plus 1 more.");
  });
  test("falls back when the model's speech is empty after cleaning", async () => {
    const r = await spokenSummary([item()], "en", opts(runOk("https://only.a/link")));
    expect(r.via).toBe("template");
  });
});
