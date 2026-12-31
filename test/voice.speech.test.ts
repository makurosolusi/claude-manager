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
    const out = cleanForSpeech("See https://x.io/a?b=1 and /Users/bip/Projects/app/src/a.ts, commit 3f9a1c7d2e (r-ab12cd) `rm -rf ./x` done.");
    expect(out).toBe("See and, commit done.");
    expect(out).not.toMatch(/https|Users|3f9a|r-ab12|rm -rf/);
  });
  test("strips paths after any non-word character, ~/x and relative paths", () => {
    for (const s of ["(/Users/bip/Projects/x/a.ts)", '"/Users/bip/Projects/y"', "at:/var/log/a/b.log", "~/notes.md", "src/voice/voice.host.ts", "path=/Users/bip/Proyek Saya/a/b.ts"]) {
      const out = cleanForSpeech(`Lihat ${s} sekarang.`);
      expect(out).not.toMatch(/Users|var|notes|src|voice|\.ts|\.log|\.md|Saya|\/|b\.ts/);
      expect(out).toContain("Lihat");
    }
  });
  test("keeps dates and plain words with a slash", () => {
    expect(cleanForSpeech("Tanggal 12/05/2026 dan dan/atau")).toBe("Tanggal 12/05/2026 dan dan/atau");
  });
  test("strips report ids in any case, emails and IPv4 addresses", () => {
    const out = cleanForSpeech("T-696 dan TASK-1234 dan C-12 ke bip@example.com di 192.168.1.20:8080 selesai");
    expect(out).toBe("dan dan ke di selesai");
  });
  test("keeps plain numbers, strips hex runs and whole UUIDs", () => {
    expect(cleanForSpeech("Total 12500000 rupiah, 1234567 item")).toBe("Total 12500000 rupiah, 1234567 item");
    expect(cleanForSpeech("run 3f9a1c7d2e dan 123e4567-e89b-42d3-a456-426614174000 ok")).toBe("run dan ok");
  });
  test("masks a credential and keeps ordinary hyphenated words", () => {
    const out = cleanForSpeech("key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 re-check later");
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).toContain("re-check");
  });
  test("plain words in backticks are read; paths, names with marks and secrets are not", () => {
    expect(cleanForSpeech("Jalankan `npm install` dulu")).toBe("Jalankan npm install dulu");
    expect(cleanForSpeech("Tekan `Stop`, lalu `re-check`.")).toBe("Tekan Stop, lalu re-check.");
    for (const code of ["src/voice/a.ts", "API_KEY=abc", "run()", "a.ts", "$HOME", "x".repeat(61), "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"]) {
      expect(cleanForSpeech(`Lihat \`${code}\` ya`)).toBe("Lihat ya");
    }
    expect(cleanForSpeech("password: `hunter2x`")).not.toContain("hunter2x");
    expect(cleanForSpeech("Ini:\n```\nnpm install\n```\nsudah")).toBe("Ini: sudah");
  });
  test("keeps ordinals, shortcuts, versions and a comparison before a number", () => {
    expect(cleanForSpeech("Ini hari ke-12.")).toBe("Ini hari ke-12.");
    expect(cleanForSpeech("tekan `Control+Option+K` atau `⌥V`")).toBe("tekan Control+Option+K atau ⌥V");
    expect(cleanForSpeech("versi `3.37.0` siap")).toBe("versi 3.37.0 siap");
    expect(cleanForSpeech("jeda <50 ms, lebih >3 kali")).toBe("jeda <50 ms, lebih >3 kali");
  });
  test("still removes code, ids and the mark of a quote", () => {
    expect(cleanForSpeech("Lihat `src/a.ts` dan `foo()` di T-2560")).toBe("Lihat dan di");
    expect(cleanForSpeech("> 5 file\n>7 lagi <b>")).toBe("5 file 7 lagi b");
  });
  test("removes a leading mark whole, list marks, and a link's address", () => {
    expect(cleanForSpeech("[re:fb70f4] Anda benar")).toBe("Anda benar");
    expect(cleanForSpeech("[T-12] Sudah selesai")).toBe("Sudah selesai");
    expect(cleanForSpeech("- Satu\n* Dua")).toBe("Satu Dua");
    expect(cleanForSpeech("[Buka Catatan](#/notes)")).toBe("Buka Catatan");
    expect(cleanForSpeech("Lihat [di sini](https://a.b/c_(d)).")).toBe("Lihat di sini.");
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

describe("names stay as written (T-766)", () => {
  test("the notice summary prompt tells the model never to translate names such as the node office", async () => {
    const argvs: string[] = [];
    const run: OneshotRun = async (argv, o) => {
      argvs.push([...argv, o.stdin].join(" "));
      return { code: 0, stdout: envelope({ speech: "Sudah terpasang di office." }), stderr: "" };
    };
    await spokenSummary([item({ text: "Installed on office." }), item({ key: "k2" })], "id", opts(run));
    expect(argvs.length).toBe(1);
    expect(argvs[0]).toContain("Never translate names");
    expect(argvs[0]).toContain("office stays office");
  });
});
