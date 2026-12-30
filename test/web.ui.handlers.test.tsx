import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Toast, TOASTER_ID } from "../src/web/components/toaster.tsx";
import { botIcon, botName, managerPersona } from "../src/web/lib/bot.persona.ts";
import { useUrlPref } from "../src/web/lib/use.layout.pref.ts";

// The repo has no DOM library (and WP1 adds no dependency): handlers are driven directly with small fakes here, and the
// same behaviour is checked in a real headless Chrome against the gallery (Esc, backdrop, auto-dismiss, keys).

const g = globalThis as Record<string, unknown>;
const saved = { document: g.document, history: g.history, location: g.location, localStorage: g.localStorage };
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; } });

describe("Toast portal", () => {
  test("every toast lands in one polite region at the end of body, created once", () => {
    const appended: Record<string, unknown>[] = [];
    g.document = {
      getElementById: (id: string) => appended.find((e) => e.id === id) ?? null,
      createElement: () => {
        const kids: { attrs: Record<string, string> }[] = [];
        const el: Record<string, unknown> = { nodeType: 1, attrs: {}, kids };
        el.setAttribute = (k: string, v: string) => { (el.attrs as Record<string, string>)[k] = v; };
        el.appendChild = (kid: { attrs: Record<string, string> }) => kids.push(kid);
        el.querySelector = (q: string) => kids.find((k) => q === `[data-slot="${k.attrs["data-slot"]}"]`) ?? null;
        return el;
      },
      body: { append: (el: Record<string, unknown>) => appended.push(el) },
    };
    const first = Toast({ tone: "success", onClose: () => {}, children: "Saved" }) as unknown as { containerInfo: Record<string, unknown> };
    const second = Toast({ tone: "danger", onClose: () => {}, children: "Failed" }) as unknown as { containerInfo: Record<string, unknown> };
    expect(appended).toHaveLength(1);
    expect(first.containerInfo).toBe(second.containerInfo);
    expect(appended[0]).toMatchObject({ id: TOASTER_ID, attrs: { "aria-label": "Notifications" } });
    expect((appended[0]!.kids as { attrs: object }[]).map((k) => k.attrs)).toMatchObject([{ "data-slot": "messages" }, { "data-slot": "toasts", "aria-live": "polite" }]);
    expect(first.containerInfo).toMatchObject({ attrs: { "data-slot": "toasts" } });
  });
  test("wide no longer changes the width", () => {
    const of = (wide: boolean) => renderToStaticMarkup(<Toast tone="info" onClose={() => {}} wide={wide}>x</Toast>);
    expect(of(true)).toBe(of(false));
  });
});

describe("useUrlPref.set", () => {
  test("rewrites the address in place (keeping history state and other params) and saves the choice", () => {
    const replaced: [unknown, string][] = [];
    const store = new Map<string, string>();
    g.location = { hash: "#/managers?q=x" };
    g.history = { state: { idx: 3 }, replaceState: (s: unknown, _t: string, url: string) => replaced.push([s, url]) };
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    let set: ((v: "grid" | "list") => void) | undefined;
    let shown = "";
    function Probe() {
      const [v, s] = useUrlPref("layout", ["grid", "list"] as const, "grid", "cm-layout:test");
      set = s;
      shown = v;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(shown).toBe("grid");
    set!("list");
    expect(replaced).toEqual([[{ idx: 3 }, "#/managers?q=x&layout=list"]]);
    expect(store.get("cm-layout:test")).toBe("list");
  });
  test("the URL wins over storage, storage over the fallback", () => {
    const store = new Map([["k", "list"]]);
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} };
    let shown = "";
    const Probe = ({ hash }: { hash: string }) => { g.location = { hash }; shown = useUrlPref("layout", ["grid", "list"] as const, "grid", "k")[0]; return null; };
    renderToStaticMarkup(<Probe hash="#/x?layout=grid" />);
    expect(shown).toBe("grid");
    renderToStaticMarkup(<Probe hash="#/x" />);
    expect(shown).toBe("list");
  });
});

describe("managerPersona", () => {
  test("Default keeps Max; a division manager gets its own stable nickname and face, never a preset agent's", () => {
    for (const id of ["manager", "main", "default"]) expect(managerPersona(id)).toEqual({ nickname: "Max", title: "Default manager", division: null, icon: null });
    const fe = managerPersona("frontend-manager");
    expect([fe.title, fe.division]).toEqual(["frontend manager", "frontend"]);
    expect(fe.icon).toMatch(/^bot:[a-z]+:[a-z]+$/);
    expect(fe.nickname).not.toBe("Max");
    expect(managerPersona("frontend")).toEqual(fe); // division id or agent id, same persona
    expect(managerPersona("frontend-manager")).toEqual(fe); // stable across calls
    const presets = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic"];
    for (const d of ["frontend", "backend", "docs", "security", "rnd"]) expect(presets).not.toContain(managerPersona(d).icon!.split(":")[1]);
    expect(botName("frontend-manager")).toBe(fe.nickname);
    expect(botIcon("frontend-manager")).toBe(fe.icon);
    expect([botName("manager"), botIcon("manager"), botIcon("coder")]).toEqual(["Max", null, null]);
  });
});
