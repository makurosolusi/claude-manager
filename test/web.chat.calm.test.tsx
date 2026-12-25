// A jump seen in a real turn (T-1526): helper cards or a tool group appear INSIDE the running reply's row, so the row only
// grows (no new row, nothing gone, no streamed text). Everything above it jumped 135-227 px in one frame.
import { afterAll, expect, test } from "bun:test";
import { createMover } from "../src/web/lib/move.ts";

const saved = { style: globalThis.getComputedStyle, media: globalThis.matchMedia, document: globalThis.document };
Object.assign(globalThis, {
  document: { documentElement: {} },
  getComputedStyle: () => ({ getPropertyValue: (n: string) => (n.startsWith("--motion") ? "200ms" : "") }),
  matchMedia: () => ({ matches: false }),
});
afterAll(() => Object.assign(globalThis, { getComputedStyle: saved.style, matchMedia: saved.media, document: saved.document }));

test("rows above a reply that grows by a block of cards glide instead of jumping", () => {
  const list = { style: { overflowY: "" } };
  const box = { clientHeight: 600, clientWidth: 700, scrollTop: 0, offsetTop: 0, getBoundingClientRect: () => ({ top: 0 }) };
  const glided: string[] = [];
  const row = (id: string, offsetTop: number, offsetHeight: number) => ({
    id, offsetTop, offsetHeight, parentElement: list, getAttribute: () => null, querySelector: () => null, // no stream caret
    animate: () => { glided.push(id); return { cancel: () => {}, effect: { getComputedTiming: () => ({ progress: 0 }) } }; },
  });
  const mine = row("mine", 300, 80), reply = row("reply", 400, 150);
  const rows = [mine, reply] as unknown as HTMLElement[];
  const mover = createMover(() => box as unknown as HTMLElement);
  mover.read(rows);
  // Three helper cards appear in the reply (+227 px); following the end moves the rows above up by as much.
  mine.offsetTop = 73; reply.offsetTop = 173; reply.offsetHeight = 377;
  mover.settle(rows, { quiet: false });
  mover.stop();
  expect(glided).toContain("mine");
});
