import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ResponseSpeed, speedTurns } from "../src/web/components/voice.speed.tsx";

const T0 = 1_000_000_000; // test-only epoch ms
/** A turn: the owner sent at T0 + `owner`, the first text came `delta` ms later, the first clip `clip` ms after that. */
const turn = (delta: number, clip: number | null, owner: number | null = 0) => ({
  turn: "t", managerId: "m1", ownerAt: owner === null ? null : T0 + owner, firstDeltaAt: T0 + delta, firstClipReadyAt: null,
  firstClipSentAt: clip === null ? null : T0 + delta + clip, chunks: 1, ttsMs: [clip],
});
const html = (timing: unknown) => renderToStaticMarkup(<ResponseSpeed status={{ timing }} />);

describe("Response speed card", () => {
  test("hidden with no data: no status, an older host, an empty list, or turns with nothing measurable", () => {
    expect(renderToStaticMarkup(<ResponseSpeed status={null} />)).toBe("");
    expect(html(undefined)).toBe("");
    expect(html([])).toBe("");
    expect(html([turn(1000, null, null)])).toBe("");
    expect(html("broken")).toBe("");
  });

  test("one turn: the last reply line in plain words, no median yet", () => {
    const out = html([turn(1200, 2100)]);
    expect(out).toContain("Response speed");
    expect(out).toContain("Last reply");
    expect(out).toContain("Heard in 1.2 s · Manager started speaking in 3.3 s · Voice started 2.1 s after his first words");
    expect(out).not.toContain("Usually");
  });

  test("several turns: the last one, and the median of the last 10", () => {
    const old = Array.from({ length: 5 }, () => turn(9000, 9000)); // older than the last 10: left out of the median
    const recent = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000].map((d) => turn(d, 1000));
    const out = html([...old, ...recent]);
    expect(out).toContain("Heard in 10.0 s · Manager started speaking in 11.0 s · Voice started 1.0 s after his first words");
    expect(out).toContain("Usually");
    expect(out).toContain("Heard in 5.5 s · Manager started speaking in 6.5 s · Voice started 1.0 s after his first words");
    expect(out).toContain("median of the last 10");
  });

  test("an unknown send time leaves out the parts that need it", () => {
    expect(html([turn(500, 1500, null)])).toContain("Voice started 1.5 s after his first words</dd>");
    expect(html([turn(500, 1500, null)])).not.toContain("Heard in");
  });

  test("malformed entries are skipped", () => {
    expect(speedTurns([null, { firstDeltaAt: "x" }, turn(1, 2)])).toHaveLength(1);
  });
});
