import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { plainMarkers } from "../src/voice/voice.plain.ts";
import { Prose } from "../src/web/components/workspace.message.tsx";
import { UNVERIFIED_RE } from "../src/verify/verify.types.ts";

// QC batch 11 (main 13d5efda), T-606: the [unverified r-…] cleaner on the chat text. Each test fails on purpose until fixed.

// FAIL: "[Unverified R-1234ABCD]" stays raw. The gate's UNVERIFIED_RE is case-insensitive (so the manager's capitalised marker is
// accepted), but plainMarkers returns early on `!text.includes("r-")`, which is case-sensitive.
test("an upper-case [Unverified R-…] marker is shown as plain words too", () => {
  const text = "Done. [Unverified R-1234ABCD] ok";
  expect(text.replace(UNVERIFIED_RE, "X")).toBe("Done. X ok"); // the gate reads it
  expect(plainMarkers(text, "en")).not.toMatch(/r-1234abcd/i);
  expect(renderToStaticMarkup(<Prose text={text} />)).not.toMatch(/R-1234ABCD/i);
});

// FAIL: "Kode `r-1234abcd` di sini" becomes "Kode `` di sini": an id inside a code span is cut out and leaves an empty code span.
test("a report id inside a code span does not leave an empty code span", () => {
  expect(plainMarkers("Kode `r-1234abcd` di sini", "id")).not.toContain("``");
});

// FAIL: "[unverified r-1234abcd, r-5678efab]" becomes "[unverified,]": the half-cleaned marker is worse than the raw one.
test("a marker listing two report ids is not left as a half-cleaned fragment", () => {
  const out = plainMarkers("Done [unverified r-1234abcd, r-5678efab]", "en");
  expect(out).not.toContain("[unverified,]");
});
