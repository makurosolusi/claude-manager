import { afterEach, describe, expect, test } from "bun:test";
import { linkMap } from "../src/control/open.links.ts";
import { judge } from "../src/desktop/desktop.gate.ts";
import type { Act } from "../src/desktop/desktop.types.ts";
import { FEATURES, routeOf } from "../src/features/features.registry.ts";
import { topicOf } from "../src/guide/guide.topics.ts";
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
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// Where the owner finds Desktop outside its own page: menu, search, "Needs you", the tab title and the maps.

afterEach(() => setCurrentLang("en"));

const item = (over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: "desktop:1", keys: ["desktop:1"], kind: "desktop", at: 1, managerId: null, taskId: null, title: "Plain title", tone: "warning", canSnooze: false, ...over });
const inputs: RowInputs = { chats: [], approvals: [], requests: [], taskHref: (id) => `#/tasks?task=${id}` };
const AGENT = "a".repeat(60);
const click = (agent: string | null, verb = "click") => ({ code: "desktop-click", facts: { agent, verb, name: 'Send "now"', app: 'Mail "Work"' } });
const grant = (which: string) => ({ code: "desktop-grant", facts: { which } });

describe("the menu and the search", () => {
  test("it stands right after Browser, in the same group, named in the page's language", () => {
    const work = NAV_GROUPS[0]!.items;
    const at = work.findIndex((i) => i.path === "/browser") + 1;
    expect([work[at]!.path, work[at]!.label]).toEqual(["/desktop", DESKTOP_NAME]);
    setCurrentLang("id");
    expect(work[at]!.label).toBe(DESKTOP_NAME);
  });
  test("the search finds it by its English and Indonesian words, also the old name", () => {
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      for (const q of ["desktop", "mouse", "keyboard", "layar", "ketik", "screen", "control", "kendali"]) {
        expect([lang, q, mergeItems(q, [], []).some((i) => i.href === "#/desktop")]).toEqual([lang, q, true]);
      }
    }
  });
  test("its row says it is about the mouse and keyboard, following the language; other rows keep their hint", () => {
    const pages = (q: string) => mergeItems(q, [], []).filter((i) => i.group === "Pages");
    const row = (q: string, href: string) => pages(q).find((i) => i.href === href)!;
    for (const [lang, q, hint] of [["id", "mouse dan key", "mouse dan keyboard"], ["en", "hands", "mouse & keyboard"]] as const) {
      setCurrentLang(lang);
      expect(pages(q).map((i) => [i.label, i.hint])).toEqual([[DESKTOP_NAME, hint]]);
      expect(row("browser", "#/browser").hint).toBeUndefined();
      expect(row("roles", "#/roles").hint).toBe("Team");
    }
  });
  test("the link map and the feature map name the page and the command", async () => {
    expect((await linkMap()).find((r) => r.path === "/desktop")).toMatchObject({ sidebar: `Work > ${DESKTOP_NAME}`, command: "claude-manager desktop see" });
    expect(FEATURES.find((f) => f.id === "desktop")).toMatchObject({ commands: ["desktop"], pages: ["/desktop"] });
    expect(routeOf("pakai mouse saya")?.id).toBe("desktop");
    for (const words of ["hands-free", "hands free", "free hand", "freehand", "bebas tangan"]) {
      expect([words, routeOf(words)?.id, topicOf(words)]).toEqual([words, "desktop", "desktop"]);
    }
  });
});

describe("Needs you", () => {
  test("a question and a lost permission read in both languages, long names and quotes kept", () => {
    setCurrentLang("id");
    expect(sayOf(item({ say: click(AGENT) }))).toEqual({ title: `${AGENT} bertanya soal Mac ini`, detail: 'Klik "Send "now"" di Mail "Work"?' });
    expect(sayOf(item({ say: click(null) })).title).toBe("Agent bertanya soal Mac ini");
    expect(sayOf(item({ say: grant("ax") }))).toEqual({ title: `${DESKTOP_NAME} perlu izin`, detail: "macOS mematikan Aksesibilitas." });
    expect(sayOf(item({ say: grant("screen") })).detail).toBe("macOS mematikan Perekaman Layar.");
  });
  test("the English texts", () => {
    const say = NEED_SAY("en");
    expect(say["desktop-click"]!(click("Max").facts)).toEqual({ title: "Max asks about this Mac", detail: 'Click "Send "now"" in Mail "Work"?' });
    expect(say["desktop-click"]!(click(null).facts).title).toBe("An agent asks about this Mac");
    expect(say["desktop-grant"]!(grant("ax").facts)).toEqual({ title: `${DESKTOP_NAME} needs a permission`, detail: "macOS turned off Accessibility." });
    expect(say["desktop-grant"]!(grant("screen").facts).detail).toBe("macOS turned off Screen Recording.");
  });
  test("each verb has its word; an unknown or missing one still asks", () => {
    const cases = [["drag", "Drag", "Seret"], ["scroll", "Scroll", "Gulir"], ["type", "Type into", "Ketik di"], ["key", "Press", "Tekan"], ["fill", "Fill in", "Isi"], ["hover", "Point at", "Arahkan ke"], ["draw", "Draw in", "Gambar di"], ["ax", "Use", "Pakai"], ["toString", "Use", "Pakai"], [undefined, "Use", "Pakai"]] as const;
    for (const [verb, en, id] of cases) {
      const facts = { agent: null, verb, name: "Send", app: "Mail" };
      expect(NEED_SAY("en")["desktop-click"]!(facts).detail).toBe(`${en} "Send" in Mail?`);
      expect(NEED_SAY("id")["desktop-click"]!(facts).detail).toBe(`${id} "Send" di Mail?`);
    }
  });
  test("a name that is empty or only repeats the app's is left out", () => {
    const cases = [
      ["type", "Terminal", "Terminal", "Type in Terminal?", "Ketik di Terminal?"],
      ["fill", "", "Safari", "Type in Safari?", "Ketik di Safari?"],
      ["hover", "", "Safari", "Point in Safari?", "Arahkan di Safari?"],
      ["draw", "", "Preview", "Draw in Preview?", "Gambar di Preview?"],
      ["toString", "", "Mail", "Use in Mail?", "Pakai di Mail?"],
      ["click", "", "Mail", "Click in Mail?", "Klik di Mail?"],
      ["other", "Terminal", "Terminal", "Use in Terminal?", "Pakai di Terminal?"],
      ["click", "Send", "Mail", 'Click "Send" in Mail?', 'Klik "Send" di Mail?'],
    ] as const;
    for (const [verb, name, app, en, id] of cases) {
      const facts = { agent: null, verb, name, app };
      expect([NEED_SAY("en")["desktop-click"]!(facts).detail, NEED_SAY("id")["desktop-click"]!(facts).detail]).toEqual([en, id]);
    }
  });
  test("a permission this page does not know is not named", () => {
    setCurrentLang("id");
    expect(sayOf(item({ say: grant("camera") }))).toEqual({ title: `${DESKTOP_NAME} perlu izin`, detail: undefined });
  });
  test("the button answers a question and opens the page for a permission", () => {
    expect(needRow(item({ say: click("Max") }), inputs).link).toEqual({ label: "Answer", href: "#/desktop" });
    expect(needRow(item({ say: grant("ax") }), inputs).link).toEqual({ label: `Open ${DESKTOP_NAME}`, href: "#/desktop" });
    setCurrentLang("id");
    expect(needRow(item({ say: click("Max") }), inputs).link!.label).toBe("Jawab");
    expect(needRow(item({ say: grant("ax") }), inputs).link!.label).toBe(`Buka ${DESKTOP_NAME}`);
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
  test("an agent's click is refused on the page's title, in both languages, both windows and with the count prefix", () => {
    const click: Act = { verb: "click", snap: "s1", at: { ref: 1 } };
    const target = { role: "AXButton", subrole: "", name: "Yes", help: "", context: [], secure: false, trash: false };
    const on = (title: string) => judge(click, { hash: "h1", spot: "p1", pid: 1, app: "Safari", bundleId: "com.apple.Safari", title, target }, new Set(), { id: "a-1", name: "Ana" });
    for (const [lang, words] of [["en", "mouse & keyboard"], ["id", "mouse dan keyboard"]] as const) {
      setCurrentLang(lang);
      for (const appWindow of [false, true]) expect(pageTitle(at("#/desktop"), [], appWindow)).toBe(`${DESKTOP_NAME} (${words}) · claude-manager`);
      const counted = titleFor({ mode: "needs", count: 2 }, pageTitle(at("#/desktop"), [], false));
      expect(counted).toStartWith("! 2 ");
      for (const title of [pageTitle(at("#/desktop"), [], false), counted]) expect(on(title)).toEqual({ refuse: "never" });
    }
  });
  test("other pages keep their titles", () => {
    expect(pageTitle(at("#/browser"), [], false)).toBe("");
    expect(pageTitle(at("#/browser"), [], true)).toBe("");
  });
});
