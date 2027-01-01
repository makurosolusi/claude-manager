// What a closed card says beside its title can name people: a manager who reads the owner's open dashboard must not see it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { DockCard, type CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { usePeopleCard } from "../src/web/components/workspace.dock.people.tsx";
import { useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { DockTile } from "../src/web/components/workspace.dock.tile.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { type DocLike, snapshot } from "../src/web/lib/drive.target.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

// test-only fixtures
const NAME = "Ana Wijaya";

const realFetch = globalThis.fetch;
const realWarn = console.warn;
let restore = () => {};
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  console.warn = () => {}; // every read fails here
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).startsWith("/api/session")) return Response.json({ token: "test-only", write: true });
    return Response.json({ error: "broken" }, { status: 500 });
  }) as unknown as typeof fetch;
  resetSession();
});
afterEach(() => { flushSync(() => root?.unmount()); root = null; resetStore(); });
afterAll(async () => {
  closeManagersSocket();
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  resetSession();
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  restore();
});

/** The drawn page as the driver's fake elements, which know the private selector. */
function copy(node: Node): FakeEl {
  const from = node as unknown as { nodeName: string; attributes: Map<string, string> };
  const kids = [...node.childNodes];
  const words = kids.filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
  return el(from.nodeName, Object.fromEntries(from.attributes), words).add(...kids.filter((n) => n.nodeType === 1).map(copy));
}
function draw(what: React.ReactNode) {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(what));
  return () => new FakeDoc(copy(box));
}
const labels = (doc: FakeDoc) => snapshot(doc as unknown as DocLike, "/workspace", 800).items.map((i) => i.label);

for (const [size, part] of [
  ["big", (privateMeta?: boolean) => <DockCard id="files" title="Files" meta={`${NAME} 2`} privateMeta={privateMeta} collapsed onToggle={() => {}}>x</DockCard>],
  ["small", (privateMeta?: boolean) => <DockTile id="files" title="Files" fact={`${NAME} 2`} privateMeta={privateMeta} open={false} wide={false} onToggle={() => {}}>x</DockTile>],
] as const) {
  test(`a closed ${size} card keeps only a private line from the snapshot; any other line is still read`, () => {
    expect(labels(draw(part(true))())).toEqual(["Files"]);
    flushSync(() => root!.unmount());
    expect(labels(draw(part())())[0]).toContain(`${NAME} 2`);
  });
}

test("the cards whose line can name people say so", () => {
  const cards: CardView[] = [];
  const Both = () => { cards.push(usePeopleCard(false), useTelegramCard(false)); return null; };
  draw(<Both />);
  expect(cards.slice(0, 2).map((c) => c.privateMeta)).toEqual([true, true]);
});
