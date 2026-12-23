import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { ReplyFooter } from "../src/web/components/workspace.reply.tsx";
import { ChangesPill } from "../src/web/components/workspace.changes.pill.tsx";
import { ChangesTab } from "../src/web/components/workspace.changes.tsx";
import * as lib from "../src/web/lib/workspace.changes.ts";

const noop = () => {};
const file = (path: string, added = 1, removed = 0) => ({ path, status: "modified" as const, added, removed, binary: false });
const entry = (over: Partial<ChangeEntry> = {}): ChangeEntry => ({ id: "u1", kind: "turn", managerId: "m1", turnId: "u1", at: "2026-12-03T10:00:00.000Z", state: "done", files: [file("a.ts", 2)], added: 2, removed: 0, ...over });
const follow = (over: Partial<ChangeEntry> = {}) => entry({ id: "f1", at: "2026-12-03T10:05:00.000Z", files: [file("a.ts", 5), file("b.ts", 3)], added: 8, ...over });
const pill = (entries: ChangeEntry[], id = "u1") => renderToStaticMarkup(<ChangesPill entry={lib.replyEntry(entries, id)} onOpen={noop} />).replaceAll("&#x27;", "'");
const tab = (entries: ChangeEntry[]) => renderToStaticMarkup(<ChangesTab root="r" focusEntry={null} onToast={noop}
  state={{ list: { available: true, entries, next: null }, error: null, entries, byTurn: () => undefined, loadMore: noop, reload: noop, upsert: noop }} />);

describe("the pill of one reply", () => {
  test("shows the host's net total of all its entries and opens the newest", () => {
    const newest = follow({ reply: { files: [file("a.ts", 6), file("b.ts", 3)], added: 9, removed: 0 } });
    expect(pill([newest, entry()])).toContain('aria-label="2 files changed +9 −0"');
    expect(lib.replyEntry([newest, entry()], "u1")!.id).toBe("f1");
  });
  test("one entry alone, also a self-started one, is the reply; another reply's entries stay out", () => {
    expect(pill([entry({ files: [], added: 0 }), follow(), entry({ id: "u0", turnId: "u0", files: [file("z.ts")] })])).toContain("2 files changed +8 −0");
  });
  test("older rows without a total still count each file once", () => {
    expect(pill([follow(), entry()])).toContain("2 files changed +10 −0");
  });
  test("a reply that was undone completely has no pill, a running turn neither", () => {
    expect(pill([entry({ id: "x", kind: "undo", undoOf: "u1", at: "2026-12-03T10:06:00Z", reply: { files: [], added: 0, removed: 0 } }), entry()])).toBe("");
    expect(pill([follow({ state: "open", files: [] }), entry()])).toBe("");
  });
  test("a part that was not tracked is said, next to what is known", () => {
    const html = pill([follow(), entry({ state: "untracked", files: [], added: 0 })]);
    expect(html).toContain("2 files changed +8 −0");
    expect(html).toContain("Some changes weren't tracked");
    expect(pill([entry({ state: "untracked", files: [] })])).toContain(lib.UNTRACKED_REPLY_NOTE);
  });
});

describe("the Changes tab", () => {
  test("a reply of several entries never offers to undo the whole reply with one of them", () => {
    expect(tab([entry()])).toContain("Undo reply");
    const html = tab([follow(), entry()]);
    expect(html).not.toContain("Undo reply");
    expect(html.match(/Undo this part/g)).toHaveLength(2);
  });
  test("a file in two entries is counted once", () => {
    expect(tab([follow(), entry()])).toContain("2 changes · 2 files");
  });
});

describe("what Undo reaches", () => {
  test("names the files and only the parts that are known", () => {
    expect(lib.undoReach(entry({ files: [file("a"), file("b"), file("c"), file("d")], kept: { merges: 1, commits: 0, messages: 1 } }))).toBe("Restores 4 files. Does not take back 1 merge. Does not unsend 1 message.");
    expect(lib.undoReach(entry({ kept: { merges: 0, commits: 2, messages: 0 } }))).toBe("Restores 1 file. Does not take back 2 commits.");
    expect(lib.undoReach(entry({ kept: { merges: 0, commits: 0, messages: 0 } }))).toBe("Restores 1 file.");
    expect(lib.undoReach(entry())).toBe("Restores 1 file.");
  });
  test("one Undo is offered only for an answer that is one whole part", () => {
    const only = (list: ChangeEntry[]) => lib.onlyPart(list, lib.replyEntry(list, "u1")!)?.id;
    expect(only([entry()])).toBe("u1");
    expect(only([follow(), entry()])).toBeUndefined();
    expect(only([follow({ reply: { files: [file("a.ts")], added: 1, removed: 0 } })])).toBeUndefined(); // a part that is not loaded here
    expect(only([entry({ id: "x", kind: "undo", undoOf: "u1" })])).toBeUndefined();
  });
});

describe("the Changes count without opening the tab", () => {
  function socket() {
    const on = new Map<string, Set<(f: unknown) => void>>();
    return {
      on: (e: string, cb: (f: unknown) => void) => { on.set(e, (on.get(e) ?? new Set()).add(cb)); return () => void on.get(e)!.delete(cb); },
      send: (e: string, f: unknown) => on.get(e)?.forEach((cb) => cb(f)),
    };
  }
  test("a closed entry, a chat elsewhere going quiet and a reconnect read the list again; a burst reads it once", async () => {
    const s = socket();
    let reads = 0;
    const off = lib.watchChanges(s as never, () => void reads++, 5);
    const settle = () => Bun.sleep(30);
    s.send("ev", { ev: { type: "delta" } });
    s.send("status", { status: "working" });
    await settle();
    expect(reads).toBe(0);
    s.send("ev", { ev: { type: "changes", entry: entry() } });
    s.send("ev", { ev: { type: "changes", entry: follow() } });
    await settle();
    expect(reads).toBe(1);
    s.send("status", { status: "waiting" });
    await settle();
    s.send("connection", { up: true });
    s.send("connection", { up: false });
    await settle();
    expect(reads).toBe(3);
    s.send("status", { status: "waiting" });
    off();
    s.send("ev", { ev: { type: "changes", entry: entry() } });
    await settle();
    expect(reads).toBe(3);
  });
  test("a read replaces the newest page and keeps older pages the owner loaded", () => {
    const old = entry({ id: "old", at: "2026-12-01T00:00:00Z" });
    const stray = entry({ id: "other-project", at: "2026-12-03T11:00:00Z" });
    const page = { available: true as const, entries: [follow(), entry()], next: entry().at };
    expect(lib.withPage({ entries: [stray, entry(), old], next: null }, page)).toEqual({ entries: [follow(), entry(), old], next: null });
    expect(lib.withPage({ entries: [], next: null }, page)).toEqual({ entries: page.entries, next: page.next });
    expect(lib.withPage({ entries: [stray, old], next: "x" }, { ...page, next: null })).toEqual({ entries: page.entries, next: null });
  });
});

test("the footer never sets one turn's tokens beside the whole reply's cost", () => {
  const html = renderToStaticMarkup(<ReplyFooter model="claude-sonnet-4-6" ms={12_000} costUsd={13.76} tokens={34_500} tools={[]} bots={[]} />);
  expect(html).toContain("Sonnet 4.6 · 12s · $13.76");
  expect(html).not.toContain("tokens");
});
