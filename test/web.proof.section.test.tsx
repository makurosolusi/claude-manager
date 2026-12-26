import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProofSection } from "../src/web/components/proof.section.tsx";
import type { ProofList, SharedProof } from "../src/proofs/proofs.types.ts";

const at = new Date(2026, 11, 20, 11, 22).getTime();
const proof = (n: number, over: Partial<SharedProof> = {}): SharedProof =>
  ({ cmProof: n, task: 2, kind: "picture", caption: `Picture ${n}`, after: { file: `/${n}.webp`, at }, at, ...over });
const draw = (proofs: ProofList | undefined, finished: boolean) => renderToStaticMarkup(<ProofSection proofs={proofs} finished={finished} hidePaths />);
const none = { items: [], total: 0 };

describe("proof section", () => {
  test("none shared: one quiet line once the work is finished, nothing while open", () => {
    expect(draw(none, true)).toContain("No picture was shared for this work.");
    expect(draw(none, false)).toBe("");
  });
  test("a host that does not say shows nothing", () => {
    expect(draw(undefined, true)).toBe("");
  });
  test("one proof: heading, when it was shared, the card, no pager", () => {
    const html = draw({ items: [proof(1)], total: 1 }, false);
    expect(html).toContain(">Proof</h3>");
    expect(html).toContain("Shared <time");
    expect(html).toContain("Picture 1");
    expect(html).not.toContain("From the step");
    expect(html).not.toContain('role="group"');
  });
  test("many: the newest two, the rest behind the pager, and what was left out is said", () => {
    const html = draw({ items: [proof(3), proof(2), proof(1)], total: 25 }, true);
    expect(html.indexOf("Picture 3")).toBeLessThan(html.indexOf("Picture 2"));
    expect(html).not.toContain("Picture 1");
    expect(html).toContain("1–2 of 3");
    expect(html).toContain("The newest 3 of 25 are here.");
  });
  test("a proof of a step names it, without a full path", () => {
    const html = draw({ items: [proof(1, { step: "Fix /Users/someone/proj/header.tsx" })], total: 1 }, false);
    expect(html).toContain("From the step: Fix …/header.tsx");
  });
});
