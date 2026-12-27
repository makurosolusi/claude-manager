import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoardBrief, briefSentence } from "../src/web/components/workspace.board.brief.tsx";
import { BoardCard, STATUS_LOOK } from "../src/web/components/workspace.board.card.tsx";
import { NEEDS_ICON } from "../src/web/lib/icon.map.ts";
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
  test("\"Needs you\" wears the one icon of \"Needs you\", amber and with its nudge", () => {
    expect(STATUS_LOOK.needs).toEqual({ tone: "warning", Icon: NEEDS_ICON, motion: "nudge" });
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

const chat = (state: string, reason: string, title = "Fix the cart") =>
  ({ id: "c", title, agent: "manager", at: "2026-06-01T00:11:00Z", state: { state, reason, since: null, workers: 0, asks: 0 } }) as CardFacts["lead"];

describe("what a card says about its chat", () => {
  test("a paused quiet chat has an amber badge and the whole reason with the restart time, never cut", () => {
    const html = card({ lead: chat("paused", "resuming"), paused: { until: NOW + 3_600_000 } });
    expect(html).toContain("lucide-pause");
    expect(html).toContain("tone-warning");
    const line = html.match(/<p data-slot="paused" class="([^"]*)">([^<]*)<\/p>/)!;
    expect(line[2]).toMatch(/^Paused: starts again (today|tomorrow) at \d\d[:.]\d\d$/);
    expect(line[1]).not.toContain("truncate");
    expect(card({ lead: chat("paused", "connection"), paused: { until: null } })).toContain("Paused: no connection</p>");
  });
  test("a quiet card says on one line what the chat was last about", () => {
    expect(card({ lead: chat("idle", "turn") })).toMatch(/data-slot="about" class="[^"]*truncate[^"]*">Fix the cart</);
  });
  test("working and ready cards say when, and ready says what", () => {
    expect(card({ status: "working", lead: chat("working", "turn") })).toContain("active 1m ago");
    const ready = card({ status: "ready", lead: chat("idle", "turn"), act: { kind: "check", chat: "c" } });
    expect(ready).toContain("Finished 1m ago");
    expect(ready).toContain('<p data-slot="doing" class="line-clamp-3 break-words leading-5">Fix the cart</p>');
  });
  test("an approval shows what would be allowed, with the list's buttons; without them one button to look", () => {
    const facts_ = { status: "needs" as const, act: { kind: "allow" as const, chat: "c" } };
    const ask = { title: "Delete files", command: "rm -rf build/tmp", details: "", buttons: [{ label: "Allow", act: { kind: "allow", id: "a1" } }, { label: "Deny", act: { kind: "deny", id: "a1" } }] };
    const html = renderToStaticMarkup(<BoardCard facts={facts(facts_)} now={NOW} selected={false} editable ask={ask as never} onDecide={noop} onOpen={noop} />);
    for (const part of ["Delete files", "rm -rf build/tmp", ">Allow<", ">Deny<"]) expect(html).toContain(part);
    expect(html).not.toContain("See and decide");
    expect(nested(html)).toBe(false);
    expect(card(facts_)).toContain(">See and decide</button>");
  });
});

describe("brief", () => {
  const none = { working: 0, needs: 0, ready: 0, paused: 0 };
  test("leaves zero counts out and says when nothing waits", () => {
    expect(briefSentence({ ...none, working: 2, needs: 1 }, true)).toBe("2 are working, 1 waits for you.");
    expect(briefSentence({ ...none, ready: 1 }, true)).toBe("1 is ready to check. Nothing waits for you.");
    expect(briefSentence({ ...none, working: 1, paused: 1 }, true)).toBe("1 is working, 1 is paused. Nothing waits for you.");
    expect(briefSentence(none, true)).toBe("Nothing waits for you.");
    setLang("id");
    expect(briefSentence({ ...none, working: 2, needs: 1 }, true)).toBe("2 sedang bekerja, 1 menunggu Anda.");
  });
  test("claims nothing about waiting before both lists were read, and keeps its row", () => {
    expect(briefSentence(none, false)).toBe("");
    expect(briefSentence({ ...none, needs: 1 }, false)).toBe("1 waits for you.");
    const html = renderToStaticMarkup(<BoardBrief brief={{ ...none, first: null }} known={false} now={NOW} onOpen={noop} onAct={noop} />);
    expect(html).toContain("min-h-16");
    expect(html).not.toContain("Nothing waits");
  });
  test("offers the last used project when nothing goes on", () => {
    const first = facts({ at: "2026-05-30T00:00:00Z" });
    const html = renderToStaticMarkup(<BoardBrief brief={{ ...none, first }} known now={NOW} onOpen={noop} onAct={noop} />);
    expect(html).toContain("Last used: shop");
    expect(html).toContain(">Open</span>");
  });
  test("on a phone only the sentence stays", () => {
    const first = facts({ status: "needs", act: { kind: "allow", chat: "c" } });
    const html = renderToStaticMarkup(<BoardBrief brief={{ ...none, needs: 1, first }} asks="Delete files" known now={NOW} onOpen={noop} onAct={noop} />);
    expect(html).toContain("shop · Delete files");
    expect(html.match(/max-sm:hidden/g)).toHaveLength(2);
  });
});
