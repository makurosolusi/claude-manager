import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoardBrief, briefSentence } from "../src/web/components/workspace.board.brief.tsx";
import { BoardCard } from "../src/web/components/workspace.board.card.tsx";
import { setCurrentLang as setLang } from "../src/lang/lang.ts";
import type { CardFacts } from "../src/web/lib/workspace.board.status.ts";

const noop = () => {};
const NOW = Date.parse("2026-06-01T00:12:00Z");
const facts = (extra: Partial<CardFacts>): CardFacts => ({
  node: { root: { id: "/p/shop", name: "shop", path_display: "~/p/shop" }, pinned: false }, status: "quiet", failed: false, lead: null, now: null, since: null,
  helpers: 0, open: 0, ready: 0, act: null, at: null, ...extra,
}) as CardFacts;
const card = (extra: Partial<CardFacts>) =>
  renderToStaticMarkup(<BoardCard facts={facts(extra)} now={NOW} selected={false} editable tag={{ id: "a", name: "antre", color: "blue" }} onOpen={noop} onMenu={noop} onAct={noop} />);
const working = { status: "working" as const, now: "Write the tests", since: Date.parse("2026-06-01T00:00:00Z"), helpers: 3 };
/** No button inside a button. */
const nested = (html: string) => (html.match(/<\/?button/g) ?? []).some((tag, i, all) => tag === "<button" && all[i + 1] === "<button");

afterEach(() => setLang("en"));

describe("board card", () => {
  test("a working card moves and says what, how long and how many helpers", () => {
    const html = card(working);
    for (const part of ['data-motion="work"', "Write the tests", "12m", "3 helpers", "antre"]) expect(html).toContain(part);
    expect(html).not.toContain("open task");
    expect(html).not.toContain("to check");
  });
  test("a stopped card says why only once", () => {
    const lead = { id: "c", state: { state: "failed", reason: "turn", since: null, workers: 0, asks: 0 } };
    const html = card({ status: "needs", failed: true, lead: lead as CardFacts["lead"], act: { kind: "open", chat: "c" } });
    expect(html.match(/Stopped by an error/g)).toHaveLength(1);
  });
  test("a quiet card is compact: no badge, no button to act", () => {
    const html = card({});
    expect(html).not.toContain("state-badge");
    expect(html).not.toContain('data-slot="doing"');
    expect(html).not.toContain(">Open<");
  });
  test("a card with something to act on has exactly one main button, and nothing nests", () => {
    const html = card({ status: "needs", act: { kind: "answer", chat: "c" } });
    expect(html.match(/data-slot="button"/g)).toHaveLength(1);
    expect(html).toContain(">Answer</button>");
    expect(nested(html)).toBe(false);
  });
  test("no stripe and no flooded card", () => {
    for (const html of [card({}), card(working)]) {
      expect(html).not.toMatch(/h-1 |--tag-bg|w-\[3px\]|border-l-|border-t-|border-dashed|border-input/);
      expect(html.match(/^<div[^>]*class="([^"]*)"/)![1]!.split(" ")).not.toContain("border"); // the card itself has no frame
    }
  });
  test("speaks Indonesian", () => {
    setLang("id");
    expect(card({ ...working, now: null })).toContain("Bekerja");
    expect(card({ status: "ready", act: { kind: "check", chat: "c" } })).toContain(">Cek</button>");
  });
});

describe("brief", () => {
  test("leaves zero counts out and says when nothing waits", () => {
    expect(briefSentence({ working: 2, needs: 1, ready: 0 }, true)).toBe("2 are working, 1 waits for you.");
    expect(briefSentence({ working: 0, needs: 0, ready: 1 }, true)).toBe("1 is ready to check. Nothing waits for you.");
    expect(briefSentence({ working: 0, needs: 0, ready: 0 }, true)).toBe("Nothing waits for you.");
    setLang("id");
    expect(briefSentence({ working: 2, needs: 1, ready: 0 }, true)).toBe("2 sedang bekerja, 1 menunggu Anda.");
  });
  test("claims nothing about waiting before both lists were read, and keeps its row", () => {
    expect(briefSentence({ working: 0, needs: 0, ready: 0 }, false)).toBe("");
    expect(briefSentence({ working: 0, needs: 1, ready: 0 }, false)).toBe("1 waits for you.");
    const html = renderToStaticMarkup(<BoardBrief brief={{ working: 0, needs: 0, ready: 0, first: null }} known={false} now={NOW} onOpen={noop} onAct={noop} />);
    expect(html).toContain("min-h-16");
    expect(html).not.toContain("Nothing waits");
  });
  test("offers the last used project when nothing goes on", () => {
    const first = facts({ at: "2026-05-30T00:00:00Z" });
    const html = renderToStaticMarkup(<BoardBrief brief={{ working: 0, needs: 0, ready: 0, first }} known now={NOW} onOpen={noop} onAct={noop} />);
    expect(html).toContain("Last used: shop");
    expect(html).toContain(">Open</span>");
  });
});
