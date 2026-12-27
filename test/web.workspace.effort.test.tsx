import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ChatOptionsView } from "../src/web/components/workspace.chips.tsx";
import { readLastEffort, rememberEffort, sendEffort, type EffortPick } from "../src/web/lib/workspace.effort.ts";
import { startFirstChat, type StartDeps } from "../src/web/lib/workspace.new.start.ts";

// T-2053: the effort pick in the message box.

type Effort = NonNullable<Parameters<typeof ChatOptionsView>[0]["effort"]>;
const noop = () => {};
afterEach(() => setCurrentLang("en"));
const draw = (levels: Partial<Effort> = {}, one = false, over: Partial<Parameters<typeof ChatOptionsView>[0]> = {}) =>renderToStaticMarkup(createElement(ChatOptionsView, {
  one, role: null, model: { picked: undefined, name: undefined, busy: false, onPick: noop },
  effort: { picked: undefined, now: undefined, busy: false, onPick: noop, ...levels },
  mode: { shown: "auto", isDefault: false, running: null, usual: null, onPick: noop },
  ...over,
}));
const checked = (html: string): string[] => {
  const menu = html.slice(html.indexOf('aria-label="Effort"'));
  return [...menu.slice(0, menu.indexOf("</div>")).matchAll(/aria-checked="true"[\s\S]*?<span class="flex-1">([^<]*)/g)].map((m) => m[1]!);
};
const button = (state: string) => `aria-label="Effort: ${state}"`;

describe("the effort button", () => {
  test("no level known: Auto, and Auto is checked", () => {
    const html = draw();
    expect(html).toContain(button("Auto"));
    expect(checked(html)).toEqual(["Auto"]);
    expect(html).toContain(">Claude&#x27;s usual level for this model<");
  });

  test("no pick: the level in use, marked as the default, with Auto checked", () => {
    const html = draw({ now: "high" });
    expect(html).toContain(button("High (default)"));
    expect(html).toContain('<span class="@max-[34rem]/box:hidden">Effort: </span>High');
    expect(checked(html)).toEqual(["Auto"]);
    expect(html).toContain("usual level for this model, now: High");
  });

  test("his pick is shown and checked", () => {
    const html = draw({ picked: "max", now: "max" });
    expect(html).toContain(button("Max"));
    expect(checked(html)).toEqual(["Max"]);
  });

  test("Claude runs another level than his pick: the button says what runs, the menu still marks the pick", () => {
    for (const one of [false, true]) {
      const html = draw({ picked: "low", now: "xhigh" }, one);
      expect(html).toContain(button("Extra high"));
    }
    expect(checked(draw({ picked: "low", now: "xhigh" }))).toEqual(["Low"]);
    expect(draw({ picked: "low", now: "xhigh", busy: true })).toContain(button("Low"));
  });

  test("a level this page does not know is written as it is, with nothing checked", () => {
    const html = draw({ picked: "turbo" });
    expect(html).toContain(button("turbo"));
    expect(checked(html)).toEqual([]);
  });

  test("the menu starts with its name as a plain line, no entry", () => {
    for (const one of [false, true]) {
      expect(draw({}, one)).toMatch(/<div role="menu" aria-label="Effort"[^>]*><p class="[^"]*text-xs text-muted-foreground">Effort<\/p><button[^>]*role="menuitemradio"/);
    }
  });

  /** What the phone's one button writes. */
  const written = (html: string) => /<button[^>]*aria-label="(Options|Opsi): [^>]*>([\s\S]*?)<svg/.exec(html)![2]!.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");

  test("on a phone the closed button writes his pick before the mode, also when Claude reports no level", () => {
    setCurrentLang("id");
    const plan = { mode: { shown: "plan", isDefault: false, running: null, usual: null, onPick: noop } };
    const html = draw({ picked: "high" }, true, plan);
    expect(written(html)).toBe("|Tinggi ·|Rencana saja|");
    expect(html).toContain('aria-label="Opsi: Bawaan, Effort: Tinggi, Rencana saja"');
    // The level gives way first, the mode only when nothing of it is left.
    expect(html).toContain('<span class="min-w-0 shrink-[999] truncate">Tinggi ·</span><span class="truncate">Rencana saja</span>');
    for (const now of [undefined, "high"]) {
      const auto = draw({ now }, true, plan);
      expect(written(auto)).toBe("|Rencana saja|");
      expect(auto).toContain('aria-label="Opsi: Bawaan, Effort: Otomatis, Rencana saja"');
    }
  });

  test("on a phone it is an entry after Model, and the one button's name holds it", () => {
    const html = draw({ picked: "low" }, true);
    const mode = /aria-label="Mode: ([^"]*)"/.exec(html)![1]!;
    expect(html).toContain(`aria-label="Options: Default, Effort: Low, ${mode}"`);
    expect(html.indexOf(button("Low"))).toBeGreaterThan(html.indexOf('aria-label="Model: Default"'));
    expect(html.indexOf(button("Low"))).toBeLessThan(html.indexOf('aria-label="Mode: '));
  });
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const posted: { url: string; body: unknown }[] = [];
function answer(status: number, body: unknown): void {
  posted.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posted.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status: init?.method === "POST" ? status : 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}
const send = async (level: Parameters<typeof sendEffort>[1], running = true) => {
  const seen: EffortPick[] = [];
  await sendEffort("m1", level, running, (p) => seen.push(p));
  return seen;
};

describe("a pick", () => {
  test("shows at once and sends exactly one request", async () => {
    answer(200, { manager: { effort: "max", effortNow: "max" }, applied: "live" });
    const [first, last] = await send("max");
    expect(first).toMatchObject({ busy: true, shown: { effort: "max" } });
    expect(last).toMatchObject({ busy: false, shown: { effort: "max" }, note: null, error: null });
    expect(posted).toEqual([{ url: "/api/managers/m1/effort", body: { effort: "max" } }]);
  });

  test("Auto sends null and forgets the remembered level", async () => {
    answer(200, { manager: {}, applied: "live" });
    await send(null);
    expect(posted.map((p) => p.body)).toEqual([{ effort: null }]);
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    rememberEffort("/p", "high", store);
    expect(readLastEffort("/p", store)).toBe("high");
    rememberEffort("/p", null, store);
    expect(readLastEffort("/p", store)).toBeUndefined();
  });

  test("a refused pick goes back to the record's level and says why", async () => {
    answer(409, { error: "this chat is busy" });
    const last = (await send("low")).at(-1)!;
    expect(last.shown).toBeNull();
    expect(last.busy).toBe(false);
    expect(last.error).toContain("this chat is busy");
  });

  test("next-start is told only for a running chat", async () => {
    answer(200, { manager: { effort: "low" }, applied: "next-start" });
    expect((await send("low")).at(-1)!.note).toBe("Applies when this chat starts again.");
    expect((await send("low", false)).at(-1)!.note).toBeNull();
  });
});

describe("a new chat with a level", () => {
  const run = async (fail: boolean) => {
    const did: string[] = [];
    const d: StartDeps = {
      startChat: async () => { did.push("start"); return { id: "m1" } as never; },
      setManagerModel: async () => ({}) as never, setPermissionMode: async () => ({}) as never,
      setManagerEffort: async (_id, level) => { did.push(`effort ${level}`); if (fail) throw new Error("no"); return {} as never; },
      send: async () => { did.push("send"); return { uuid: "u" }; },
      rename: async () => ({}) as never,
    };
    const r = await startFirstChat("/p", "claude", { text: "hi", images: [], mode: null, effort: "high" }, d);
    return { ok: r.ok, did };
  };

  test("starts, sets the level, then sends", async () => {
    expect(await run(false)).toEqual({ ok: true, did: ["start", "effort high", "send"] });
  });

  test("the message still goes when the level cannot be set", async () => {
    expect(await run(true)).toEqual({ ok: true, did: ["start", "effort high", "send"] });
  });
});
