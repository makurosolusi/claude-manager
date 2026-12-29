import { expect, test } from "bun:test";
import { langName, sampleText, TRY_CLIP_MAX_BYTES, TRY_SAY, tryListen } from "../src/web/lib/speech.models.client.ts";

// The words and limits of Settings › Voice › Try it.

test("a language tag reads as its name, or as itself when unknown", () => {
  expect([langName("id"), langName("zz-unknown")]).toEqual(["Indonesian", "zz-unknown"]);
});

test("the sample sentence follows the language, English otherwise", () => {
  expect(sampleText("id")).toBe("Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.");
  expect(sampleText("fr")).toBe("Hi, this is your manager. Your task is done and ready to check.");
});

test("a clip over 2 MB never leaves the page", async () => {
  expect(await tryListen(new Blob([new Uint8Array(TRY_CLIP_MAX_BYTES + 1)]), "audio/webm")).toEqual({ error: TRY_SAY.big, code: "too-long" });
});
