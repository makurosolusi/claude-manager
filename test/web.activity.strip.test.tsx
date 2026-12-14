import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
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
  test("the terminal view's bots are chips that wrap, with no +N folding", () => {
    const html = renderToStaticMarkup(<ActivityStrip speaker={{ nickname: "Claude", role: "claude", title: "Claude", manager: false }} live mood="waiting" label="Waiting" bots={six} onOpenWorker={() => {}} />);
    expect(html).toContain("flex-wrap");
    expect(html).toContain("Bot5");
    expect(html).not.toContain("more");
  });
});
