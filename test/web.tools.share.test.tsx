import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem } from "../src/needs/needs.types.ts";
import type { ToolboxFacts } from "../src/tools/tools.types.ts";
import { runNeedAct, type NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { ToolboxSharing } from "../src/web/components/tools.share.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { needRow } from "../src/web/lib/overview.suggest.ts";
import { shareTool } from "../src/web/lib/tools.share.act.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const SHA = "b".repeat(64);
const SITES = ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com", "g.com", "h.com"];
const reach = { project: "read" as const, network: true, hosts: SITES, secrets: [] };
const purpose = { en: "Says words", id: "Mengucapkan kata" };
const item = (over: Partial<NonNullable<NeedItem["tool"]>> = {}): NeedItem => ({
  key: `tool:say-it:2:${SHA.slice(0, 12)}`, keys: [`tool:say-it:2:${SHA.slice(0, 12)}`], kind: "tool", tone: "warning", at: 1, managerId: null, taskId: null,
  title: "Let every project use say-it?", say: { code: "tool-share", facts: { id: "say-it" } }, canSnooze: true, tool: { id: "say-it", version: 2, sha256: SHA, reach, purpose, ...over },
});
const actions: NeedsActions = { busy: new Set(), act: () => {}, answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };
const card = (it = item(), over: Partial<NeedsActions> = {}) =>
  renderToStaticMarkup(createElement(NeedRowView, { row: needRow(it, { chats: [], approvals: [], requests: [], taskHref: () => "#/t" }), who: "", now: 2, readOnly: false, actions: { ...actions, ...over }, requests: [] }));

afterEach(() => setCurrentLang("en"));

describe("the card", () => {
  test("says what it does, what it reaches and that it was checked, with both answers, in both languages", () => {
    for (const [lang, parts] of [
      ["en", ["Let every project use say-it?", "Says words", SITES.join(", "), "Tests passed; another agent checked it.", "What it reads could be sent to those sites.", "Yes, share", "No, keep it in its project"]],
      ["id", ["Izinkan semua proyek memakai say-it?", "Mengucapkan kata", SITES.join(", "), "Ujinya lolos dan agent lain sudah memeriksanya.", "Isi file yang dibacanya bisa ikut terkirim ke situs-situs itu.", "Ya, izinkan", "Tidak, cukup di proyeknya"]],
    ] as const) {
      setCurrentLang(lang);
      for (const part of parts) expect(card()).toContain(part);
      expect(card()).toContain("tool=toolbox%2Fsay-it");
    }
  });

  test("one that cannot both read and send has no warning; any site is said; a long purpose is cut", () => {
    expect(card(item({ reach: { ...reach, project: "none" } }))).not.toContain("could be sent");
    expect(card(item({ reach: { ...reach, hosts: [] } }))).toContain("Goes online, to any site.");
    const long = card(item({ purpose: { en: "w".repeat(300), id: "w" } }));
    expect(long).toContain(`${"w".repeat(160)}…`);
    expect(long).not.toContain("w".repeat(161));
  });

  test("a long purpose shows whole in place on Show all, and is cut again on Show less", async () => {
    const restore = installTinyDom();
    try {
      await server(() => Response.json({ on: false }), async () => {
        const box = tinyBox();
        const root = createRoot(box);
        const long = item({ purpose: { en: "w".repeat(300), id: "w" } });
        const row = needRow(long, { chats: [], approvals: [], requests: [], taskHref: () => "#/t" });
        flushSync(() => root.render(createElement(NeedRowView, { row, now: 2, readOnly: false, actions, requests: [] })));
        expect(markupOf(box)).not.toContain("w".repeat(161));
        for (const [label, whole] of [["Show all", true], ["Show less", false]] as const) {
          flushSync(() => press(box, label)({ detail: 1 }));
          expect(markupOf(box).includes("w".repeat(300))).toBe(whole);
        }
        flushSync(() => root.unmount());
        await Bun.sleep(20);
      });
    } finally {
      restore();
    }
  });

  test("says where the tool was made, in both languages, unless project names are hidden", async () => {
    const restore = installTinyDom();
    try {
      for (const [lang, on, line] of [["en", false, "Made in toko-online"], ["id", false, "Dibuat di proyek toko-online"], ["en", true, "Made in toko-online"]] as const) {
        setCurrentLang(lang);
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async () => Response.json({ on })) as unknown as typeof fetch;
        resetStore();
        const box = tinyBox();
        const root = createRoot(box);
        try {
          const row = needRow(item({ madeIn: "toko-online" }), { chats: [], approvals: [], requests: [], taskHref: () => "#/t" });
          flushSync(() => root.render(createElement(NeedRowView, { row, now: 2, readOnly: false, actions, requests: [] })));
          await Bun.sleep(30);
          expect(markupOf(box).includes(line)).toBe(!on);
          flushSync(() => root.unmount());
          await Bun.sleep(20);
        } finally {
          globalThis.fetch = realFetch;
          resetStore();
        }
      }
    } finally {
      restore();
    }
  });

  test("what could be sent stands right after the sites and before the tests, on the card and the page", () => {
    for (const [lang, hosts, sites, sends, passed] of [
      ["en", SITES, "h.com.", "What it reads could be sent to those sites.", "Tests passed"],
      ["id", SITES, "h.com.", "Isi file yang dibacanya bisa ikut terkirim ke situs-situs itu.", "Ujinya lolos"],
      ["en", [], "to any site.", "What it reads could be sent there.", "Tests passed"],
      ["id", [], "ke situs mana pun.", "Isi file yang dibacanya bisa ikut terkirim ke sana.", "Ujinya lolos"],
    ] as const) {
      setCurrentLang(lang);
      const may = { ...reach, hosts: [...hosts] };
      for (const html of [card(item({ reach: may })), block({ version: 3, share: { ...share(false), may } })]) {
        const at = [sites, sends, passed].map((part) => html.indexOf(part));
        expect(at.every((n) => n > 0)).toBe(true);
        expect(at).toEqual([...at].sort((a, b) => a - b));
      }
    }
  });

  test("a purpose is cut only when it is longer than 240 letters, then to 160", () => {
    for (const [length, cut] of [[185, false], [240, false], [241, true]] as const) {
      const html = card(item({ purpose: { en: "w".repeat(length), id: "w" } }));
      expect(html.includes("w".repeat(length))).toBe(!cut);
      expect(html.includes(`${"w".repeat(160)}…`)).toBe(cut);
      expect(html.includes("Show all")).toBe(cut);
    }
  });

  test("why the answer was not saved stands on the card of that tool", () => {
    const failed = new Map([["say-it", { act: { action: "withdraw" as const, id: "say-it" }, text: "it changed since you saw it" }]]);
    expect(card(item(), { failed })).toContain("it changed since you saw it");
    expect(card(item({ id: "other" }), { failed })).not.toContain("it changed since you saw it");
  });
});

type Node = { textContent: string; childNodes: Node[] };
/** The click handler of the button that says `label`. */
function press(box: unknown, label: string): (e: object) => void {
  const find = (n: Node): ((e: object) => void) | undefined => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: (e: object) => void } | undefined;
    if (props?.onClick && n.textContent === label) return props.onClick;
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
    return undefined;
  };
  const found = find(box as Node);
  if (!found) throw new Error(`no button says "${label}"`);
  return found;
}

/** Answers the dashboard's calls; `sent` holds the bodies of the acts. */
async function server(answer: () => Response, check: (sent: unknown[]) => Promise<void>) {
  const realFetch = globalThis.fetch;
  const sent: unknown[] = [];
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url) === "/api/session") return Response.json({ token: "t", write: true });
    if (!String(url).endsWith("/toolbox/act")) return Response.json({});
    sent.push(JSON.parse(String(init?.body)));
    return answer();
  }) as typeof fetch;
  resetStore();
  resetSession();
  try {
    await check(sent);
  } finally {
    globalThis.fetch = realFetch;
    warn.mockRestore();
    resetStore();
    resetSession();
  }
}

const yes = { action: "approve" as const, id: "say-it", version: 2, sha256: SHA };

describe("answering", () => {
  test("a yes and a no send what was shown, and Undo takes either back", () =>
    server(() => Response.json({ ok: true }), async (sent) => {
      for (const [action, text] of [["approve", "Every project may use say-it"], ["refuse", "say-it stays in its project"]] as const) {
        const done = await runNeedAct({ kind: "share", ...yes, action }, item(), []);
        expect(done).toMatchObject({ text });
        await done!.undo!();
        expect(sent.splice(0)).toEqual([{ ...yes, action }, { ...yes, action: "unanswer" }]);
      }
    }));

  test("the same answer twice while it runs is one request", () =>
    server(() => Response.json({ ok: true }), async (sent) => {
      await Promise.all([shareTool(yes), shareTool(yes)]);
      expect(sent).toHaveLength(1);
    }));

  test("a refusal gives the host's reason; a stopped service is named", async () => {
    await server(() => Response.json({ refused: "say-it changed since you saw it." }), async () => {
      await expect(runNeedAct({ kind: "share", ...yes }, item(), [])).rejects.toThrow("say-it changed since you saw it.");
    });
    await server(() => Response.json({ error: "no host", action: "start-host" }, { status: 503 }), async () => {
      expect(await shareTool(yes)).toMatchObject({ hostDown: true, text: "It was not shared, because the app's background service is stopped." });
    });
  });
});

const facts = (over: Partial<ToolboxFacts> = {}): ToolboxFacts => ({ state: "reviewed", version: 2, live: null, madeBy: "toolsmith", bornIn: "shop", may: { project: "read", hosts: SITES, secrets: [] }, ...over });
const share = (answered: boolean, version = 2) => ({ version, sha256: SHA, may: reach, purpose, answered });
const block = (over: Partial<ToolboxFacts>) => renderToStaticMarkup(createElement(ToolboxSharing, { id: "say-it", facts: facts(over), onActed: () => {} }));
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("the Sharing block of the page", () => {
  test("each state says where it stands, with the buttons that change it", () => {
    const waits = block({ share: share(false) });
    expect(buttons(waits)).toEqual(["Yes, share", "No, keep it in its project"]);
    expect(block({ version: 3, share: share(false) })).toContain("f.com, g.com, h.com");
    const shared = block({ state: "shared", live: 2 });
    expect(shared).toContain("Every project may use version 2.");
    expect(buttons(shared)).toEqual(["Stop sharing"]);
    const said = block({ share: share(true) });
    expect(said).toContain("Stays in its project, as you chose.");
    expect(buttons(said)).toEqual(["Let every project use it"]);
    const early = block({ state: "tested" });
    expect(early).toContain("You are asked after its tests and review.");
    expect(buttons(early)).toEqual([]);
    const newer = block({ live: 1, share: share(false) });
    expect(newer).toContain("Every project may use version 1.");
    expect(buttons(newer)).toEqual(["Stop sharing", "Yes, share", "No, keep it in its project"]);
    for (const over of [{ state: "archived" as const, share: share(false) }, { state: null, problem: "changed" as const }]) expect(block(over)).toBe("");
  });

  test("a standing yes keeps Stop sharing while the tool is paused; after stopping it stays home", () => {
    for (const [lang, paused, stop, stays] of [
      ["en", "You allowed sharing. It is paused until its tests pass again.", "Stop sharing", "Stays in its project, as you chose."],
      ["id", "Anda mengizinkan berbagi. Dijeda sampai ujinya lolos lagi.", "Berhenti berbagi", "Tetap di proyeknya, sesuai pilihan Anda."],
    ] as const) {
      setCurrentLang(lang);
      const waits = block({ state: "draft", sharing: "yes" });
      expect(waits).toContain(paused);
      expect(buttons(waits)).toEqual([stop]);
      const stopped = block({ state: "draft", sharing: "no" });
      expect(stopped).toContain(stays);
      expect(buttons(stopped)).toEqual([]);
      expect(stopped).not.toContain(paused);
    }
  });

  test("for the version the page shows above, purpose and reach are not said again; for another all of it is", () => {
    const same = block({ share: share(false) });
    for (const part of ["Says words", "a.com", "Version 2"]) expect(same).not.toContain(part);
    for (const part of ["Tests passed; another agent checked it.", "What it reads could be sent to those sites."]) expect(same).toContain(part);
    const older = block({ version: 3, share: share(false) });
    for (const part of ["Version 2", "Says words", "h.com", "Tests passed", "What it reads could be sent"]) expect(older).toContain(part);
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const html = block({ live: 1, share: share(false) });
    for (const part of ["Berbagi", "Semua proyek boleh memakai versi 1.", "Berhenti berbagi", "Izinkan semua proyek memakai say-it?", "Ya, izinkan"]) expect(html).toContain(part);
  });

  test("a double click answers once, and the block then shows the answer", async () => {
    const restore = installTinyDom();
    try {
      await server(() => Response.json({ ok: true }), async (sent) => {
        const box = tinyBox();
        const root = createRoot(box);
        let acted = 0;
        flushSync(() => root.render(createElement(ToolboxSharing, { id: "say-it", facts: facts({ share: share(false) }), onActed: () => void acted++ })));
        const yesPressed = press(box, "Yes, share");
        yesPressed({ detail: 1 });
        yesPressed({ detail: 2 });
        await Bun.sleep(30);
        expect(sent).toEqual([yes]);
        expect(markupOf(box)).toContain("Every project may use version 2.");
        expect(acted).toBe(1);
        flushSync(() => root.unmount());
        await Bun.sleep(20);
      });
    } finally {
      restore();
    }
  });
});
