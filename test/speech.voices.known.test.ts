import { expect, test } from "bun:test";
import { sampleText } from "../src/speech/speech.voices.known.ts";

test("sampleText: Indonesian, else English", () => {
  expect(sampleText("id")).toStartWith("Halo");
  expect(sampleText("fr")).toStartWith("Hi");
});
