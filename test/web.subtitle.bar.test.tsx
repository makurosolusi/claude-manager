import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SubtitleBar } from "../src/web/components/subtitle.bar.tsx";
import { SubtitlesSetting } from "../src/web/components/subtitle.setting.tsx";
import { clipStarted, hideSubtitles, noteClipText, resetSubtitles, setSubtitlesOn } from "../src/web/lib/subtitle.store.ts";

const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
beforeEach(() => { g.localStorage = memoryStorage(); g.window = { dispatchEvent: () => true }; resetSubtitles(); });
afterEach(() => { resetSubtitles(); g.localStorage = saved.localStorage; g.window = saved.window; });

const bar = () => renderToStaticMarkup(<SubtitleBar box={{ current: null }} managerId="m1" />);
function playTwo() {
  noteClipText({ id: "c0", text: "First part.", turn: "t1", managerId: "m1" });
  noteClipText({ id: "c1", text: "Then the second part.", turn: "t1", managerId: "m1" });
  clipStarted("c0", 1, () => 0);
  clipStarted("c1", 1, () => 0);
}

test("nothing playing: no bar", () => {
  expect(bar()).toBe("");
});

test("the sentence being read, word by word, under the one before it, with a ✕", () => {
  playTwo();
  const html = bar();
  expect(html).toContain('aria-label="Subtitles"');
  expect(html).toContain("First part.");
  expect(html.match(/<span data-lit|<span class="rounded-sm/g)?.length).toBe(4); // one span per word
  expect(html).toContain('aria-label="Hide subtitles"');
});

test("hidden by its ✕ or by the setting", () => {
  playTwo();
  hideSubtitles();
  expect(bar()).toBe("");
  resetSubtitles();
  playTwo();
  setSubtitlesOn(false);
  expect(bar()).toBe("");
});

test("the Settings row shows the switch on by default", () => {
  const html = renderToStaticMarkup(<SubtitlesSetting />);
  expect(html).toContain('id="setting-voice-subtitles"');
  expect(html).toMatch(/role="switch"[^>]*checked=""/);
});
