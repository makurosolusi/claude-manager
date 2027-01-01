import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { ProofCard } from "../src/web/components/proof.card.tsx";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { PROOF_TOOL, type Proof } from "../src/proofs/proofs.types.ts";

const at = new Date(2026, 11, 20, 11, 22).getTime();
const proof: Proof = { cmProof: 1, task: 2, kind: "picture", caption: "The page is tidy", before: { file: "/b.webp", at }, after: { file: "/a.webp", at } };
const call = (over: Partial<ToolCall> = {}): ToolCall => ({ id: "t1", name: PROOF_TOOL, input: {}, status: "done", preview: JSON.stringify(proof), ...over });

describe("proof card", () => {
  test("before and after stand side by side, one above the other on a phone, with the caption once", () => {
    const html = renderToStaticMarkup(<ProofCard proof={proof} />);
    expect(html).toContain("grid grid-cols-1 gap-2");
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("<time");
    expect(html.indexOf(">Before<")).toBeLessThan(html.indexOf(">After<"));
    expect(html.match(/The page is tidy/g)).toHaveLength(1);
    expect(html).not.toContain("No earlier picture");
  });
  test("a single after says there is no earlier picture and stays narrow", () => {
    const html = renderToStaticMarkup(<ProofCard proof={{ ...proof, before: undefined }} />);
    expect(html).toContain("No earlier picture");
    expect(html).toContain("sm:max-w-sm");
    expect(html).not.toContain("grid-cols-2");
  });
  test("the owner's own picture and a part of the screen are named so", () => {
    const html = renderToStaticMarkup(<ProofCard proof={{ ...proof, beforeFrom: "owner", part: true }} />);
    expect(html).toContain(">Your picture<");
    expect(html).toContain(">After · part of the screen<");
    expect(html).not.toContain(">Before<");
  });
  test("a tall pair stands side by side on a phone too, in phone frames held before loading", () => {
    const html = renderToStaticMarkup(<ProofCard proof={{ ...proof, width: 390, height: 844 }} />);
    expect(html).toContain("grid gap-2 grid-cols-2");
    expect(html).not.toContain("grid-cols-1");
    expect(html.match(/aspect-ratio:9 \/ 16/g)).toHaveLength(2);
    expect(html.match(/aria-busy="true"/g)).toHaveLength(2);
    expect(html).toContain("max-w-lg");
    expect(renderToStaticMarkup(<ProofCard proof={{ ...proof, before: undefined, width: 390, height: 844 }} />)).toContain("max-w-60");
  });
  test("a wide picture's frame follows its ratio, a very flat one is capped, and a video uses its still's size", () => {
    const wide = renderToStaticMarkup(<ProofCard proof={{ ...proof, width: 1200, height: 800 }} />);
    expect(wide.match(/aspect-ratio:1\.5"/g)).toHaveLength(2);
    expect(wide).toContain("grid-cols-1 sm:grid-cols-2");
    expect(renderToStaticMarkup(<ProofCard proof={{ ...proof, width: 2000, height: 100 }} />)).toContain('aspect-ratio:3"');
    expect(renderToStaticMarkup(<ProofCard proof={{ ...proof, kind: "video", before: undefined, width: 390, height: 844 }} />)).toContain("aspect-ratio:9 / 16");
  });
  test("a video is labelled as one", () => {
    const html = renderToStaticMarkup(<ProofCard proof={{ ...proof, kind: "video", before: undefined }} />);
    expect(html).toContain(">Video<");
    expect(html).not.toContain("No earlier picture");
  });
  test("sound has a card of its own, also when its tracks are missing from a damaged record", () => {
    for (const tracks of [undefined, [], [{ file: "/a.m4a", at, title: "Calm" }]]) {
      const html = renderToStaticMarkup(<ProofCard proof={{ ...proof, kind: "audio", before: undefined, after: { file: "/a.m4a", at }, tracks }} />);
      expect(html).toContain(">Audio<");
      expect(html).toContain("sm:max-w-md");
      expect(html.match(/<audio/g)).toHaveLength(1);
      expect(html).not.toContain("No earlier picture");
    }
  });
  test("the card stands under the folded work line, live and after a reload", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call(), call({ id: "t2", name: "Bash", preview: "ok" })]} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("The page is tidy");
  });
  test("a failed or unfinished share draws no card", () => {
    for (const over of [{ status: "error" as const }, { status: "running" as const, preview: undefined }, { preview: "proof_share failed: no task" }]) {
      expect(renderToStaticMarkup(<ToolGroup tools={[call(over)]} />)).not.toContain("<figure");
    }
  });
});
