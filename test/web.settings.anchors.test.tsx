import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSection } from "../src/web/components/settings.sections.tsx";
import { VoiceBody } from "../src/web/components/voice.page.tsx";
import type { PageProps } from "../src/web/lib/page.props.ts";
import type { ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import type { VoiceView } from "../src/web/lib/voice.client.ts";
import type { ConfigRowView, ConfigView } from "../src/web/lib/settings.client.ts";
import { ENTRIES, entryOnDashboard, SECTIONS } from "../src/web/lib/settings.registry.ts";

// Every Settings entry needs an element ⌘K and `?focus=<id>` can jump to (spotlight.ts: data-spot, then setting-<id>, then <id>).
const ctx = { since: "", range: "7d", dataVersion: 0, params: new URLSearchParams() } as unknown as PageProps;
// test-only rows, shaped like GET /api/config: one plain row per config key the registry names
const row = (key: string): ConfigRowView => ({
  key, value: 1, default: 1, type: "int", allowed: "", summary: key, applies: null, range: undefined, nullable: false, ownerOnly: false,
} as unknown as ConfigRowView);
const view: ConfigView = { settings: ENTRIES.flatMap((e) => (e.configKey ? [row(e.configKey)] : [])), etag: "e1", local: true };
const config = { view, error: undefined, reload: () => {} };
/** Entries a static render cannot show: their block waits for a fetch. Each renders through an anchored wrapper once loaded. */
const AFTER_FETCH: Record<string, string> = {
  managerApprovalGraceMin: "Protection › Advanced, shown after /api/policy loads (ConfigRows → SettingBlock)",
  logDetail: "Protection › Advanced, shown after /api/policy loads (ConfigRows → SettingBlock)",
  "feedback-queue": "shown after /api/feedback loads (Block)",
  "feedback-reader": "shown after /api/feedback loads (Block)",
  // Voice steps 1 to 3 draw their rows after /api/speech. A cold ?focus= link waits for them (spotlight.ts polls); the test below draws them.
  // No anchor on the "Loading…" step: the link would land on that and never open the row.
  "speech-listen": "Voice › step 3 (ListenRow)",
  "speech-speak": "Voice › step 3 (SpeakRow)",
  "speech-auto": "Voice › step 3 (OrderMode)",
};
const VOICE_STEPS = ["speech-providers", "voice-try", "speech-listen", "speech-speak", "speech-auto"];
const anchored = (html: string, id: string) => [`id="setting-${id}"`, `data-spot="${id}"`, `id="${id}"`].some((a) => html.includes(a));

describe("every settings entry has an anchor", () => {
  for (const s of SECTIONS) {
    test(s.id, () => {
      const html = renderToStaticMarkup(<SettingsSection id={s.id} ctx={ctx} config={config} write />);
      for (const e of ENTRIES.filter((x) => x.section === s.id)) {
        // hidden by design: typing from paired devices is on hold (Terminal input unless saved "paired"); see entryOnDashboard
        if (!entryOnDashboard(e)) continue;
        if (AFTER_FETCH[e.id]) continue;
        expect(anchored(html, e.id) ? e.id : `${e.id}: no anchor`).toBe(e.id);
      }
    });
  }

  test("Voice steps 1 to 3, once /api/speech is there: every entry and every spot in it", () => {
    const provider = (id: ProviderView["id"], name: string) => ({ id, name, can: ["listen", "speak"], listen: 0, speak: 0, keySaved: true, keyUrl: null, status: "ready", until: null, free: false,
      health: { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } } }) as ProviderView;
    const speech: SpeechView = { providers: [provider("server", "Custom"), provider("openai", "OpenAI"), provider("openrouter", "OpenRouter")],
      cant: { listen: null, speak: null }, oldKeys: [], listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0 };
    const none = () => {};
    const html = renderToStaticMarkup(<VoiceBody write config={view} Anchor={({ id, children }) => <div id={`setting-${id}`}>{children}</div>}
      speech={{ view: speech, error: undefined }} voice={{ view: { settings: { lang: null }, status: null } as unknown as VoiceView, error: undefined }} tick={0} now={0} checking={false} lines={[]} message={null}
      telegram={{ on: false }} repliesOn={null} browser={{ on: false, blocked: false, set: none }} onTest={none} onReload={none} onView={none} onConfig={none} onChoice={async () => {}} onSet={none} />);
    const ids = ENTRIES.filter((e) => VOICE_STEPS.includes(e.id)).flatMap((e) => [e.id, ...(e.spots ?? []).map((s) => s.id)]);
    expect(ids.length).toBeGreaterThan(VOICE_STEPS.length);
    expect(ids.filter((id) => !anchored(html, id))).toEqual([]);
  });
});
