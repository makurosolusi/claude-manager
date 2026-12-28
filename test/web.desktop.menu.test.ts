import { afterEach, describe, expect, test } from "bun:test";
import { linkMap } from "../src/control/open.links.ts";
import { FEATURES, routeOf } from "../src/features/features.registry.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem, NeedKind } from "../src/needs/needs.types.ts";
import { needIcon } from "../src/web/components/needs.mark.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { NEED_SAY, sayOf } from "../src/web/lib/host.say.ts";
import { pageTitle } from "../src/web/lib/install.app.ts";
import { needRow, type RowInputs } from "../src/web/lib/overview.suggest.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { titleFor } from "../src/web/lib/tab.status.ts";

// Where the owner finds Desktop outside its own page: menu, search, "Needs you", the tab title and the maps.

afterEach(() => setCurrentLang("en"));

const item = (over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: "desktop:1", keys: ["desktop:1"], kind: "desktop", at: 1, managerId: null, taskId: null, title: "Plain title", tone: "warning", canSnooze: false, ...over });
const inputs: RowInputs = { chats: [], approvals: [], requests: [], taskHref: (id) => `#/tasks?task=${id}` };
const AGENT = "a".repeat(60);
const click = (agent: string | null, verb = "click") => ({ code: "desktop-click", facts: { agent, verb, name: 'Send "now"', app: 'Mail "Work"' } });
const grant = (which: string) => ({ code: "desktop-grant", facts: { which } });

describe("the menu and the search", () => {
  test("Desktop stands right after Browser, in the same group", () => {
    const work = NAV_GROUPS[0]!.items.map((i) => i.path);
    expect(work[work.indexOf("/browser") + 1]).toBe("/desktop");
  });
  test("the search finds it by its English and Indonesian words", () => {
    for (const q of ["desktop", "mouse", "keyboard", "layar", "screen", "control", "kendali"]) {
      expect([q, mergeItems(q, [], []).some((i) => i.href === "#/desktop")]).toEqual([q, true]);
    }
  });
  test("the link map and the feature map name the page and the command", async () => {
    expect((await linkMap()).find((r) => r.path === "/desktop")).toMatchObject({ sidebar: "Work > Desktop", command: "claude-manager desktop see" });
    expect(FEATURES.find((f) => f.id === "desktop")).toMatchObject({ commands: ["desktop"], pages: ["/desktop"] });
    expect(routeOf("pakai mouse saya")?.id).toBe("desktop");
  });
});

describe("Needs you", () => {
  test("a question and a lost permission read in both languages, long names and quotes kept", () => {
    setCurrentLang("id");
    expect(sayOf(item({ say: click(AGENT) }))).toEqual({ title: `${AGENT} bertanya soal Mac ini`, detail: 'Klik "Send "now"" di Mail "Work"?' });
    expect(sayOf(item({ say: click(null) })).title).toBe("Agent bertanya soal Mac ini");
    expect(sayOf(item({ say: grant("ax") }))).toEqual({ title: "Desktop perlu izin", detail: "macOS mematikan Aksesibilitas." });
    expect(sayOf(item({ say: grant("screen") })).detail).toBe("macOS mematikan Perekaman Layar.");
  });
  test("the English texts", () => {
    const say = NEED_SAY("en");
    expect(say["desktop-click"]!(click("Max").facts)).toEqual({ title: "Max asks about this Mac", detail: 'Click "Send "now"" in Mail "Work"?' });
    expect(say["desktop-click"]!(click(null).facts).title).toBe("An agent asks about this Mac");
    expect(say["desktop-grant"]!(grant("ax").facts)).toEqual({ title: "Desktop needs a permission", detail: "macOS turned off Accessibility." });
    expect(say["desktop-grant"]!(grant("screen").facts).detail).toBe("macOS turned off Screen Recording.");
  });
  test("each verb has its word; an unknown or missing one still asks", () => {
    const cases = [["drag", "Drag", "Seret"], ["scroll", "Scroll", "Gulir"], ["type", "Type into", "Ketik di"], ["key", "Press", "Tekan"], ["hover", "Use", "Pakai"], ["ax", "Use", "Pakai"], ["toString", "Use", "Pakai"], [undefined, "Use", "Pakai"]] as const;
    for (const [verb, en, id] of cases) {
      const facts = { agent: null, verb, name: "Send", app: "Mail" };
      expect(NEED_SAY("en")["desktop-click"]!(facts).detail).toBe(`${en} "Send" in Mail?`);
      expect(NEED_SAY("id")["desktop-click"]!(facts).detail).toBe(`${id} "Send" di Mail?`);
    }
  });
  test("a permission this page does not know is not named", () => {
    setCurrentLang("id");
    expect(sayOf(item({ say: grant("camera") }))).toEqual({ title: "Desktop perlu izin", detail: undefined });
  });
  test("the button answers a question and opens the page for a permission", () => {
    expect(needRow(item({ say: click("Max") }), inputs).link).toEqual({ label: "Answer", href: "#/desktop" });
    expect(needRow(item({ say: grant("ax") }), inputs).link).toEqual({ label: "Open Desktop", href: "#/desktop" });
    setCurrentLang("id");
    expect(needRow(item({ say: click("Max") }), inputs).link!.label).toBe("Jawab");
    expect(needRow(item({ say: grant("ax") }), inputs).link!.label).toBe("Buka Desktop");
  });
  test("a kind from a newer host shows with its plain title and no button of its own", () => {
    const unknown = item({ kind: "from-later" as NeedKind, say: { code: "from-later", facts: {} } });
    setCurrentLang("id");
    expect(needRow(unknown, inputs)).toEqual({ item: unknown, buttons: [], link: undefined });
    expect(sayOf(unknown).title).toBe("Plain title");
    expect(() => needIcon({ item: unknown, ask: undefined })).not.toThrow();
  });
});

describe("the tab title", () => {
  const at = (hash: string) => parseHash(hash);
  test("Desktop has both words, in a tab and in the app window, with the count prefix", () => {
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      for (const appWindow of [false, true]) expect(pageTitle(at("#/desktop"), [], appWindow)).toBe("Desktop · claude-manager");
    }
    setCurrentLang("en");
    expect(titleFor({ mode: "needs", count: 2 }, pageTitle(at("#/desktop"), [], false))).toBe("! 2 need you · Desktop · claude-manager");
  });
  test("other pages keep their titles", () => {
    expect(pageTitle(at("#/browser"), [], false)).toBe("");
    expect(pageTitle(at("#/browser"), [], true)).toBe("");
  });
});
