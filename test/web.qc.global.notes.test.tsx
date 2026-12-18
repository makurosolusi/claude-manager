import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GlobalNotesView } from "../src/web/components/brain.global.tsx";
import type { GlobalNotesState } from "../src/web/lib/brain.global.use.ts";
import type { MemoryItem } from "../src/brain/brain.memory.types.ts";

// T-390 visual QC (390px wide): the "Suggested for all projects" row squeezed the note text into a one-character column
// (screenshot qc-shots/06-global-notes-390-light-BUG-pending-squeezed.png) and pushed Promote / Dismiss off screen.
// The text span is `min-w-0 flex-1` inside a wrapping flex row; flex-1 has a zero basis, so the long source label wins
// all the width. A fix gives the text its own line or a minimum width on narrow screens.

const cand = (): MemoryItem => ({
  id: "g1", text: "Owner prefers short answers", scope: "global", pinned: false, createdAt: "2026-12-18T06:54:19.085Z", // test-only
  source: { by: "manager:731dc1fb-0922-4035-b3c2-9260ed6af2e1", project: "-Users-bip-Projects-claude-manager" }, uses: 0, // test-only
});

const state = (): GlobalNotesState => ({
  view: { items: [], candidates: [cand()], etag: "e1" }, error: null, notice: null,
  closeNotice: () => {}, add: async () => null, edit: async () => null, remove: () => {}, pin: () => {}, move: () => {},
  decide: () => {}, confirm: () => {}, undo: () => {},
});

describe("Global notes, pending suggestions on a phone", () => {
  test("the suggestion text cannot collapse to a sliver beside the source label", () => {
    const html = renderToStaticMarkup(<GlobalNotesView s={state()} readOnly={false} brainKey={null} />);
    const span = html.match(/<span class="([^"]*)">Owner prefers short answers<\/span>/);
    expect(span).not.toBeNull();
    // Accept any guard: its own full-width line, or a real minimum width.
    expect(span![1]).toMatch(/basis-full|w-full|min-w-\[|min-w-(?!0\b)\d|min-w-(xs|sm|md)/);
  });
});
