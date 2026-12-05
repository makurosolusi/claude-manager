import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageTabs, tabStep } from "../src/web/components/page.header.tsx";
import { Toast, TOASTER_ID } from "../src/web/components/toaster.tsx";
import { botIcon, botName, managerPersona } from "../src/web/lib/bot.persona.ts";
import { useUrlPref } from "../src/web/lib/use.layout.pref.ts";

// The repo has no DOM library (and WP1 adds no dependency): handlers are driven directly with small fakes here, and the
// same behaviour is checked in a real headless Chrome against the gallery (Esc, backdrop, auto-dismiss, keys).

const g = globalThis as Record<string, unknown>;
const saved = { document: g.document, history: g.history, location: g.location, localStorage: g.localStorage };
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; } });

describe("PageTabs keys", () => {
  const tabs = [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }] as const;
  function press(value: string, key: string) {
    const changed: string[] = [];
    const focused: string[] = [];
    g.document = { getElementById: (id: string) => ({ focus: () => focused.push(id) }) };
    let prevented = false;
    const row = PageTabs({ tabs, value, onChange: (id) => changed.push(id), label: "Views", idBase: "v" })!;
    (row.props as { onKeyDown: (e: unknown) => void }).onKeyDown({ key, preventDefault: () => { prevented = true; } });
    return { changed, focused, prevented };
  }
  test("arrows wrap, Home and End jump; the new tab is selected and focused", () => {
    expect(press("a", "ArrowRight")).toEqual({ changed: ["b"], focused: ["v-tab-b"], prevented: true });
    expect(press("c", "ArrowRight").changed).toEqual(["a"]);
    expect(press("a", "ArrowLeft").changed).toEqual(["c"]);
    expect(press("b", "Home").changed).toEqual(["a"]);
    expect(press("a", "End")).toMatchObject({ changed: ["c"], focused: ["v-tab-c"] });
  });
  test("other keys are left alone; no tabs renders nothing", () => {
    expect(press("a", "Enter")).toEqual({ changed: [], focused: [], prevented: false });
    expect(tabStep("ArrowRight", 0, 0)).toBe(-1);
    expect(PageTabs({ tabs: [], value: "a", onChange: () => {}, label: "None", idBase: "n" })).toBeNull();
  });
});

describe("Toast portal", () => {
  test("every toast lands in one polite region at the end of body, created once", () => {
    const appended: Record<string, unknown>[] = [];
    g.document = {
      getElementById: (id: string) => appended.find((e) => e.id === id) ?? null,
      createElement: () => { const el: Record<string, unknown> = { nodeType: 1, attrs: {} }; el.setAttribute = (k: string, v: string) => { (el.attrs as Record<string, string>)[k] = v; }; return el; },
      body: { append: (el: Record<string, unknown>) => appended.push(el) },
    };
    const first = Toast({ tone: "success", onClose: () => {}, children: "Saved" }) as unknown as { containerInfo: Record<string, unknown> };
    const second = Toast({ tone: "danger", onClose: () => {}, children: "Failed" }) as unknown as { containerInfo: Record<string, unknown> };
    expect(appended).toHaveLength(1);
    expect(first.containerInfo).toBe(second.containerInfo);
    expect(first.containerInfo).toMatchObject({ id: TOASTER_ID, attrs: { "aria-live": "polite", "aria-label": "Notifications" } });
    expect(String(first.containerInfo.className)).toContain("[&>*:nth-last-child(n+4)]:hidden"); // at most 3 show
  });
  test("wide keeps the AgentNotice width", () => {
    expect(renderToStaticMarkup(<Toast tone="info" onClose={() => {}} wide>x</Toast>)).toContain("sm:w-[28rem]");
    expect(renderToStaticMarkup(<Toast tone="info" onClose={() => {}}>x</Toast>)).toContain("sm:w-96");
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
    const presets = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger"];
    for (const d of ["frontend", "backend", "docs", "security", "rnd"]) expect(presets).not.toContain(managerPersona(d).icon!.split(":")[1]);
    expect(managerPersona("backend").icon).not.toBe(fe.icon);
    expect(botName("frontend-manager")).toBe(fe.nickname);
    expect(botIcon("frontend-manager")).toBe(fe.icon);
    expect([botName("manager"), botIcon("manager"), botIcon("coder")]).toEqual(["Max", null, null]);
  });
});
