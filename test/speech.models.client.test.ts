import { expect, test } from "bun:test";
import { costWords, langName, langWords, priceWords, sampleText, TRY_CLIP_MAX_BYTES, TRY_SAY, tryListen, tryListenUrl } from "../src/web/lib/speech.models.client.ts";

// T-779 group B: the plain words of Settings › Voice › Listening and Speaking.

test("prices read in plain words", () => {
  expect(priceWords({ usd: 0.04, unit: "audio-hour", minSeconds: 10 })).toBe("$0.04 per hour of audio · min 10 s");
  expect(priceWords({ usd: 0.111, unit: "audio-hour" })).toBe("$0.111 per hour of audio");
  expect(priceWords({ usd: 15, unit: "mchar" })).toBe("$15 per 1M characters");
  expect(priceWords({ usd: 10, unit: "mtoken-audio" })).toBe("$10 per 1M audio tokens");
  expect(priceWords({ usd: 0, unit: "mchar" })).toBe("Free");
  expect(priceWords(null)).toBe("Price not listed");
});

test("languages read against the owner's", () => {
  expect(langWords({ role: "listen", languages: null }, "id")).toBe("Many languages");
  expect(langWords({ role: "speak", languages: ["en"] }, "id")).toBe("English only");
  expect(langWords({ role: "speak", languages: ["en", "id"] }, "id")).toBe("Speaks Indonesian");
  expect(langWords({ role: "listen", languages: ["en", "id"] }, "id")).toBe("Understands Indonesian");
  expect(langWords({ role: "speak", languages: ["en", "fr", "de"] }, "id")).toBe("3 languages, not Indonesian");
  expect(langName("zz-unknown")).toBe("zz-unknown");
});

test("costs: reported, computed here, free tier or not reported", () => {
  expect(costWords(0.0001)).toBe("$0.0001");
  expect(costWords(0.0012, { approx: true })).toBe("≈ $0.0012"); // fmtUsd: two significant digits below a cent
  expect(costWords(0)).toBe("free tier");
  expect(costWords(0, { here: true })).toBe("free");
  expect(costWords(null, { here: true })).toBe("free");
  expect(costWords(null)).toBe("cost not reported");
});

test("the sample sentence follows the language, English otherwise", () => {
  expect(sampleText("id")).toBe("Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.");
  expect(sampleText("fr")).toBe("Hi, this is your manager. Your task is done and ready to check.");
});

test("a try url carries the provider and model escaped; a clip over 2 MB never leaves the page", async () => {
  expect(tryListenUrl("openrouter", "openai/whisper-1")).toBe("/api/speech/try/listen?id=openrouter&model=openai%2Fwhisper-1");
  expect(await tryListen(new Blob([new Uint8Array(TRY_CLIP_MAX_BYTES + 1)]), "audio/webm", "openai", "whisper-large-v3")).toEqual({ error: TRY_SAY.big, code: "too-long" });
});
