import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MoreChip, StripChips } from "../src/web/components/workspace.activity.tsx";
import { CHIP_GAP, CHIP_W, FACE_W, fitCount, MORE_W } from "../src/web/lib/workspace.strip.ts";
import type { ActiveBot } from "../src/web/lib/workspace.turn.ts";

const bot = (i: number): ActiveBot => ({ taskId: `t${i}`, name: "coder", nickname: `Bot${i}`, step: "working", since: "2026-12-14T10:00:00Z" } as ActiveBot); // test-only
const six = Array.from({ length: 6 }, (_, i) => bot(i));
const W = Array<number>(6).fill(CHIP_W);
const total = (n: number) => n * CHIP_W + (n - 1) * CHIP_GAP;

describe("fitCount", () => {
  test("all fit: no room reserved for +N", () => {
    expect(fitCount(total(6), W)).toBe(6);
    expect(fitCount(5000, W)).toBe(6);
    expect(fitCount(0, [])).toBe(0);
  });
  test("partial: reserves the +N chip", () => {
    expect(fitCount(total(3) + CHIP_GAP + MORE_W, W)).toBe(3);
    expect(fitCount(total(3) + CHIP_GAP + MORE_W - 1, W)).toBe(2);
  });
  test("none fit", () => {
    expect(fitCount(CHIP_W, W)).toBe(0);
    expect(fitCount(0, W)).toBe(0);
  });
  test("faces are narrower", () => {
    expect(fitCount(300, Array(6).fill(FACE_W))).toBe(4);
  });
});

describe("strip render", () => {
  const props = { bots: six, shells: [], shellInfos: [] };
  test("6 chips with limit 3 render +3 more as a labelled button", () => {
    const html = renderToStaticMarkup(<StripChips {...props} limit={3} onShowAll={() => {}} />);
    expect(html).toContain("+3 more");
    expect(html).toContain('aria-label="Show 3 more in the Work board"');
    expect(html).toContain("Bot2");
    expect(html).not.toContain("Bot3");
  });
  test("without onShowAll there is no +N button; before measuring every chip shows", () => {
    expect(renderToStaticMarkup(<StripChips {...props} limit={3} />)).not.toContain("more");
    const all = renderToStaticMarkup(<StripChips {...props} onShowAll={() => {}} />);
    expect(all).toContain("Bot5");
    expect(all).not.toContain("more");
  });
  test("the +N chip calls onShowAll", () => {
    let calls = 0;
    const el = MoreChip({ count: 3, onShowAll: () => { calls += 1; } }) as { type: string; props: { onClick: () => void } };
    expect(el.type).toBe("button");
    el.props.onClick();
    expect(calls).toBe(1);
  });
});
