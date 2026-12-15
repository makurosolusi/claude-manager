import { expect, test } from "bun:test";
import { dialogArgs } from "../src/server/browser.ops.ts";

// Wave 3 real-Chrome acceptance (agent-browser 0.45.1, Chrome 159). Fails on purpose until the bug is fixed.

// Reproduction: prompt() in the live view, type "-x", press OK. Nothing reaches the page and the dialog stays open.
// Real run: `agent-browser --session S dialog accept -x` answers the page's prompt() with "-x" (exit 0), and so did
// `dialog accept -- -x` not (it reported "No dialog is showing" because the first call had already answered).
// So the CLI takes "-x" as text and dialogArgs' leading "-" refusal (browser.ops.ts) blocks a valid answer.
test("a prompt answer that starts with '-' is passed to dialog accept", () => {
  expect(dialogArgs(true, "-x")).toEqual(["dialog", "accept", "-x"]);
});
