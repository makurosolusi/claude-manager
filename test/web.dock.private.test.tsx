// What a closed card says beside its title can name people: a manager who reads the owner's open dashboard must not see it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ChatsState } from "../src/chats/chats.types.ts";
import { DockCard, type CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { usePeopleCard } from "../src/web/components/workspace.dock.people.tsx";
import { useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { DockTile } from "../src/web/components/workspace.dock.tile.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { chatsStore } from "../src/web/lib/chats.use.ts";
import { isPrivate } from "../src/web/lib/drive.read.ts";
import { type DocLike, snapshot } from "../src/web/lib/drive.target.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

// test-only fixtures
const NAME = "Ana Wijaya";
const CHATS: ChatsState = {
  step: "ready", me: { id: "9", name: "Me" }, unread: 2, since: null,
  chats: [{ id: "1", name: NAME, kind: "person", unread: 2, marked: false, muted: false, pinned: false, topics: false, canSend: true, avatar: null, web: "https://web.telegram.org/a/#1", rev: 1,
    last: { seq: 1, at: Date.now() - 60_000, mine: false, from: null, text: "hello", media: null, event: null, state: null } }],
};
const data: DockData = {
  run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 1, costUsd: 0 }, board: null, onOpenBoard: () => {},
};

const realFetch = globalThis.fetch;
const realWarn = console.warn;
let restore = () => {};
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  console.warn = () => {}; // every read but the chats fails here
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.startsWith("/api/session")) return Response.json({ token: "test-only", write: true });
    return url === "/api/chats" ? Response.json(CHATS) : Response.json({ error: "broken" }, { status: 500 });
  }) as unknown as typeof fetch;
  resetSession();
});
afterEach(() => { flushSync(() => root?.unmount()); root = null; resetStore(); });
afterAll(async () => {
  closeManagersSocket();
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  Object.assign(chatsStore, { view: { state: null, trouble: null, okAt: null, thread: null, faces: new Map() } });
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

test("the Messages card in the column: neither the snapshot nor a label or title outside the private part names who wrote", async () => {
  const page = draw(createElement(ChatDock, { docked: true, ...data }));
  await Bun.sleep(50);
  flushSync(() => {});
  const doc = page();
  expect(doc.root.textContent).toContain(`${NAME} 2`); // he sees it
  expect(JSON.stringify(snapshot(doc as unknown as DocLike, "/workspace", 800))).not.toContain(NAME);
  const open = doc.all().filter((e) => !isPrivate(e as unknown as Element));
  expect(open.filter((e) => e.text.includes(NAME) || [...e.attrs.values()].some((v) => v.includes(NAME)))).toEqual([]);
  expect(labels(doc).some((l) => l.startsWith("Messages"))).toBe(true); // the card itself can still be found
});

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
