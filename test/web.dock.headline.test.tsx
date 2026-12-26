import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang, type Lang } from "../src/lang/lang.ts";
import { goToNeeds, Headline } from "../src/web/components/workspace.dock.headline.tsx";
import { NEEDS_HREF } from "../src/web/lib/managers.attention.ts";
import { verdict, type VerdictInput } from "../src/web/lib/workspace.dock.verdict.ts";

// The Overview's headline (docs/plans/overview-redesign-t1662.md §1). "Server gone" is the column's ServerGone, not drawn here.

const CALM: VerdictInput = { waits: 0, working: 0, due: 0, stuck: 0, reminders: "ok", allClear: true, loading: false, empty: false, readOnly: false };
const say = (lang: Lang, over: Partial<VerdictInput>) => {
  setCurrentLang(lang);
  return verdict({ ...CALM, ...over });
};
const real = { document: globalThis.document, window: globalThis.window, matchMedia: globalThis.matchMedia };
afterEach(() => { setCurrentLang("en"); Object.assign(globalThis, real); });

describe("the words", () => {
  const rows: [string, Partial<VerdictInput>, string, string, string][] = [
    ["waits and work", { waits: 1, working: 3, allClear: false }, "warning", "1 thing waits for you, 3 at work", "1 hal menunggu Anda, 3 bekerja"],
    ["waits", { waits: 2, allClear: false }, "warning", "2 things wait for you", "2 hal menunggu Anda"],
    ["work", { working: 3 }, "info", "3 at work, nothing needs you", "3 bekerja, tidak ada yang perlu Anda"],
    ["calm", {}, "success", "All calm, nothing needs you", "Semua tenang, tidak ada yang perlu Anda"],
    ["first use", { empty: true }, "neutral", "Nothing here yet", "Belum ada apa-apa"],
    ["loading", { loading: true, allClear: false }, "neutral", "Checking…", "Memeriksa…"],
    ["unknown", { allClear: false }, "neutral", "Couldn't check what waits for you", "Tidak bisa memeriksa apa yang menunggu Anda"],
  ];
  test.each(rows)("%s", (_, over, tone, en, id) => {
    expect(say("en", over)).toEqual({ tone: tone as never, text: en });
    expect(say("id", over)).toEqual({ tone: tone as never, text: id });
  });
  test("read-only: the same verdict, and a hint only while something waits", () => {
    expect(say("en", { waits: 1, readOnly: true })).toEqual({ tone: "warning", text: "1 thing waits for you", hint: "You can look here, not answer." });
    expect(say("id", { waits: 1, readOnly: true }).hint).toBe("Di sini hanya bisa melihat.");
    expect(say("en", { readOnly: true })).toEqual({ tone: "success", text: "All calm, nothing needs you" });
  });
  test("work while the list is not known: only who works, with why", () => {
    expect(say("en", { working: 3, allClear: false, note: "as of 14:02" })).toEqual({ tone: "info", text: "3 at work", hint: "as of 14:02" });
    expect(say("id", { working: 3, allClear: false }).text).toBe("3 bekerja");
  });
  test("a due reminder is never calm: it is the sentence, unless something waits", () => {
    expect(say("en", { due: 1 })).toEqual({ tone: "warning", to: "reminders", text: "1 reminder is due" });
    expect(say("id", { due: 1 }).text).toBe("1 pengingat jatuh tempo");
    expect(say("en", { due: 2, working: 3 }).text).toBe("2 reminders are due, 3 at work");
    expect(say("en", { due: 1, waits: 2 })).toEqual({ tone: "warning", text: "2 things wait for you" });
    for (const over of [{}, { empty: true }, { loading: true }, { allClear: false }, { working: 1 }])
      expect(say("en", { ...over, due: 1 }).text).not.toMatch(/nothing/i);
  });
  test("reminders still loading: the loading state, not calm", () => {
    expect(say("en", { reminders: "loading" })).toEqual({ tone: "neutral", text: "Checking…" });
    expect(say("id", { reminders: "loading", working: 2 }).text).toBe("Memeriksa…");
    expect(say("en", { reminders: "loading", waits: 1 }).text).toBe("1 thing waits for you");
  });
  test("reminders not read: never calm, says so, and keeps what is known", () => {
    expect(say("en", { reminders: "failed" })).toEqual({ tone: "neutral", text: "Couldn't read your reminders" });
    expect(say("id", { reminders: "failed", empty: true })).toEqual({ tone: "neutral", text: "Pengingat tidak bisa dibaca" });
    expect(say("en", { reminders: "failed", waits: 2 })).toEqual({ tone: "warning", text: "2 things wait for you", hint: "Couldn't read your reminders" });
    expect(say("en", { reminders: "failed", working: 3 })).toEqual({ tone: "info", text: "3 at work", hint: "Couldn't read your reminders" });
    expect(say("en", { reminders: "failed", due: 1 })).toEqual({ tone: "warning", to: "reminders", text: "1 reminder is due", hint: "Couldn't read your reminders" });
  });
  test("a stuck task is never 'nothing needs you': alone, with work, with waiting", () => {
    expect(say("en", { stuck: 2 })).toEqual({ tone: "warning", to: "work", text: "2 stuck" });
    expect(say("id", { stuck: 2 }).text).toBe("2 macet");
    expect(say("en", { stuck: 2, working: 2 })).toEqual({ tone: "warning", to: "work", text: "2 at work, 2 stuck" });
    expect(say("id", { stuck: 1, working: 2 }).text).toBe("2 bekerja, 1 macet");
    expect(say("en", { stuck: 2, waits: 1 })).toEqual({ tone: "warning", text: "1 thing waits for you, 2 stuck" });
    expect(say("en", { stuck: 1, due: 1 })).toEqual({ tone: "warning", to: "reminders", text: "1 reminder is due, 1 stuck" });
  });
  test("unknown and loading never say calm, first use included", () => {
    for (const lang of ["en", "id"] as const)
      for (const over of [{ loading: true }, {}, { empty: true }, { working: 2 }, { loading: true, working: 2 }])
        expect(say(lang, { ...over, allClear: false }).text).not.toMatch(/calm|tenang|nothing|tidak ada|belum ada/i);
    expect(say("en", { loading: true }).text).toBe("Checking…");
  });
});

describe("the headline", () => {
  const draw = (over: Partial<VerdictInput>) => renderToStaticMarkup(createElement(Headline, verdict({ ...CALM, ...over })));

  test("a status with icon and words; a button only while something waits", () => {
    const waiting = draw({ waits: 1, readOnly: true });
    expect(waiting).toStartWith('<div role="status"');
    expect(waiting).toMatch(/<button type="button"[^>]*><svg[^>]*aria-hidden="true"/);
    expect(waiting).toContain("1 thing waits for you");
    expect(waiting).toContain("You can look here, not answer.");
    for (const over of [{}, { working: 1 }, { loading: true }, { allClear: false }]) {
      expect(draw(over)).toMatch(/<p [^>]*><svg/);
      expect(draw(over)).not.toContain("<button");
    }
  });
  test("pressed, it opens the Needs you card and puts the focus on it", () => {
    const did: unknown[] = [];
    const card = { open: false, scrollIntoView: (o: unknown) => did.push(o), querySelector: () => ({ focus: () => did.push("focus") }) };
    Object.assign(globalThis, { document: { getElementById: (id: string) => (id === "dock-needs" ? card : null) }, matchMedia: () => ({ matches: true }) });
    goToNeeds(() => did.push("left"));
    expect(card.open).toBe(true);
    expect(did).toEqual([{ block: "nearest", behavior: "auto" }, "focus"]);
  });
  test("a due reminder leads to the Reminders tile, opened and focused; hidden, to the Reminders page", () => {
    const did: unknown[] = [];
    const card = { open: false, scrollIntoView: () => {}, querySelector: () => ({ focus: () => did.push("focus") }) };
    const location = { hash: "" };
    Object.assign(globalThis, { document: { getElementById: (id: string) => (id === "dock-coming" ? card : null) }, matchMedia: () => ({ matches: true }), window: { location } });
    goToNeeds(undefined, "reminders");
    expect([card.open, did, location.hash]).toEqual([true, ["focus"], ""]);
    Object.assign(globalThis, { document: { getElementById: () => null } });
    goToNeeds(undefined, "reminders");
    expect(location.hash).toBe("#/reminders");
  });
  test("stuck work leads to My work, also drawn inside Your requests; hidden, to the stuck tasks", () => {
    const card = { open: false, scrollIntoView: () => {}, querySelector: () => null };
    const location = { hash: "" };
    Object.assign(globalThis, { document: { getElementById: (id: string) => (id === "dock-work" ? { closest: () => card } : null) }, matchMedia: () => ({ matches: true }), window: { location } });
    goToNeeds(undefined, "work");
    expect([card.open, location.hash]).toEqual([true, ""]);
    Object.assign(globalThis, { document: { getElementById: () => null } });
    goToNeeds(undefined, "work");
    expect(location.hash).toContain("status=blocked");
  });
  test("with the card hidden it goes to the Needs you page, and the drawer steps aside", () => {
    let left = 0;
    const location = { hash: "" };
    Object.assign(globalThis, { document: { getElementById: () => null }, window: { location } });
    goToNeeds(() => left++);
    expect([location.hash, left]).toEqual([NEEDS_HREF, 1]);
  });
});
