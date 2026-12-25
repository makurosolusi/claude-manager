// T-1406: in Indonesian a request's row and its details show the host's own "Not closed: no evidence" in the reader's words.
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { JourneyDetails } from "../src/web/components/workspace.journey.details.tsx";
import { progressOf } from "../src/web/lib/workspace.journey.ts";
import type { Journey } from "../src/board/journey.types.ts";

afterEach(() => setCurrentLang("en"));

const SAID = "Belum ditutup: belum ada bukti hasilnya";
/** What the server sends for a task in review with why set: the step is "checking" (no step.why), the reason is work.detail. */
const held = (state: Journey["state"]): Journey => ({
  requestId: 5, title: "Cetak label harga", asked: "", askedAt: 0, state, total: 1, done: 0, eta: null, waiting: [], events: [], updatedAt: 0,
  steps: [{ title: "Cetak label harga", state: "checking" }],
  work: { state: "paused", detail: "Not closed: no evidence" },
} as unknown as Journey);

test("a request held in review says why in Indonesian on its row", () => {
  setCurrentLang("id");
  expect(progressOf(held("paused")).text).toBe(SAID);
});

test("and in its opened details", () => {
  setCurrentLang("id");
  // A paused request's details say only that nobody works on it; a working one reaches the reason.
  const html = renderToStaticMarkup(<JourneyDetails j={held("working")} name={undefined} hidePaths={false} now={0} ask={null} allEvents={false} onToggleAll={() => {}} />);
  expect(html).toContain(SAID);
  expect(html).not.toContain("Not closed");
});
