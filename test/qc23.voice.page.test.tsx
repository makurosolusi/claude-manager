// QC23 (T-770 Voice page): regression tests for bugs seen on the isolated dashboard. Each fails on purpose until fixed.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEditor } from "../src/web/components/speech.order.tsx";
import { settingItems } from "../src/web/lib/palette.settings.ts";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import type { VoiceView } from "../src/web/lib/voice.client.ts";
import { abilitiesOf, runChecks } from "../src/web/lib/voice.abilities.ts";

const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
/** A fresh install: no key anywhere. */
const EMPTY: SpeechView = {
  providers: [
    p({ id: "server", name: "Speech server", can: ["speak"], speak: 0 }),
    p({ id: "openai", name: "OpenAI", can: ["listen"], listen: 0, free: true }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1 }),
  ],
  cant: { listen: null, speak: null }, oldKeys: [], listenReady: false, speakReady: false, auto: false,
  saved: { listen: ["openai", "openrouter"], speak: ["openrouter", "server"] },
  last: { listen: null, speak: null }, monthUsd: 0,
};

test("Test everything with no keys does not say 'Now try the mic' (the mic button is disabled) and says what to do", async () => {
  // Seen: clicking Test everything on a fresh install shows only "Now try the mic" while Try the mic is greyed out.
  const { lines } = await runChecks(EMPTY, false, { check: async () => ({ results: [] }), speak: async () => ({ ok: true }) as never, reload: async () => EMPTY });
  expect(lines.map((l) => l.text)).not.toContain("Now try the mic");
  expect(lines.some((l) => /key/i.test(l.text))).toBe(true);
});

test("Spoken updates row warns 'Needs a key that speaks' like Spoken replies does, not just a green On switch", () => {
  // Seen: the row shows the switch On plus [Add a key] but no badge saying why it can't speak.
  const rows = abilitiesOf(EMPTY, {} as VoiceView, { telegramOn: false, repliesOn: 0, canRecord: true });
  const updates = rows.find((r) => r.id === "updates");
  expect(updates?.badge?.text).toBe("Needs a key that speaks");
});

test("palette: Try the mic and Test everything are not filed under Spoken updates (they live in the status hero)", () => {
  // Seen: ⌘K "try the mic" reads "Settings › Voice › Spoken updates".
  for (const q of ["try the mic", "test everything"]) expect(settingItems(q)[0]?.hint).not.toContain("Spoken updates");
});

test("My order: the ↑ just pressed keeps keyboard focus (not natively disabled), so focus is not dropped to <body>", () => {
  // Seen: focus OpenRouter ↑ (speaking), press Enter: it moves to the top, its ↑ becomes `disabled` and focus falls to BODY.
  const html = renderToStaticMarkup(<OrderEditor view={EMPTY} disabled={false} onOrder={() => {}} />);
  const topUp = /<button[^>]*aria-label="Move OpenAI up for listening"[^>]*>/.exec(html)?.[0] ?? ""; // OpenAI is first for listening
  expect(topUp).not.toBe("");
  expect(topUp).not.toMatch(/\sdisabled=""/);
});
