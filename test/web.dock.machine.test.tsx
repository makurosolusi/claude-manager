import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { MachineNow, SystemView } from "../src/server/machine.types.ts";
import { DockCard, type CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { useCards, type DockData } from "../src/web/components/workspace.dock.data.tsx";
import { useMachineCard } from "../src/web/components/workspace.dock.machine.tsx";
import { foldedFact, heldLine, helperReason, slowLines } from "../src/web/lib/machine.card.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES, type DockCardId } from "../src/web/lib/workspace.layout.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const GB = 1024 ** 3;
const system = (o: Partial<SystemView> = {}): SystemView => ({
  platform: "darwin", cpus: 8, load: [9.2, 0, 0], cpuPct: 42, sampledAt: "", errors: [],
  mem: { totalBytes: 16 * GB, availableBytes: 8 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 },
  disks: [{ mount: "~", totalBytes: 100 * GB, freeBytes: 50 * GB, roots: ["home"] }], ...o,
});
const view = (o: Partial<MachineNow> = {}): MachineNow => ({
  system: system(), helpers: { fit: 2, most: 4, limit: "processor", here: 1, elsewhere: 0, held: null }, top: null, ...o,
});

let answer: MachineNow | Error;
const asked: string[] = [];
const fake = async (url: unknown) => {
  const at = new URL(String(url), "http://localhost");
  if (at.pathname === "/api/session") return Response.json({ token: "test" });
  if (at.pathname !== "/api/machine/now") return Response.json({ error: "not here" }, { status: 404 });
  asked.push(at.searchParams.get("chat") ?? "");
  return answer instanceof Error ? Response.json({ error: answer.message }, { status: 500 }) : Response.json(answer);
};

const realFetch = globalThis.fetch;
let restore = () => {};
let box: HTMLElement;
let root: Root;
let card: CardView;
let n = 0;
let chat = "";

beforeAll(() => {
  restore = installTinyDom();
  globalThis.fetch = fake as unknown as typeof fetch;
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  globalThis.fetch = realFetch;
  restore();
});
// A chat of its own per test: the answers are held for the page, by chat.
beforeEach(() => { asked.length = 0; answer = view(); chat = `machine-${++n}`; box = tinyBox(); root = createRoot(box); });
afterEach(() => { flushSync(() => root.unmount()); setCurrentLang("en"); setSystemTime(); });

function Card() {
  card = useMachineCard(true, chat);
  return createElement("div", null, card.body);
}
const settle = async () => { await Bun.sleep(5); flushSync(() => {}); };
const draw = async (a: MachineNow | Error = view()) => { answer = a; flushSync(() => root.render(createElement(Card))); await settle(); };
const TAG = /<(?:"[^"]*"|[^>"])*>/g;
const text = () => markupOf(box).replace(TAG, " ").replace(/\s+/g, " ").trim();

describe("the Machine card", () => {
  test("how busy, how many helpers, and why", async () => {
    await draw();
    expect(text()).toContain("1 running, at most 2 right now");
    expect(text()).toContain("The processor is what limits it");
    expect(text()).toContain("42%");
    expect(card.meta).toBe("CPU 42% · RAM 50%");
    expect(markupOf(box)).toContain('href="#/machine"');
    expect(asked).toEqual([chat]);
  });

  test("the processor's reason names the idle cores the limit counts", () => {
    const says = (cpuPct: number | null, limit: MachineNow["helpers"]["limit"] = "processor") =>
      helperReason(view({ system: system({ cpuPct }), helpers: { ...view().helpers, limit } }));
    const both = (cpuPct: number | null) => {
      setCurrentLang("en");
      const en = says(cpuPct);
      setCurrentLang("id");
      return [en, says(cpuPct)];
    };
    expect(both(56)).toEqual(["The processor is what limits it: 3 of 8 cores are free.", "Yang membatasi: prosesor, 3 dari 8 inti kosong."]);
    expect(both(87)).toEqual(["The processor is what limits it: 1 of 8 cores is free.", "Yang membatasi: prosesor, 1 dari 8 inti kosong."]);
    expect(both(97)).toEqual(["The processor is what limits it: almost no core is free.", "Yang membatasi: prosesor, hampir tidak ada inti yang kosong."]);
    expect(both(null)).toEqual(["The processor is what limits it: much work is waiting for it.", "Yang membatasi: prosesor, banyak pekerjaan mengantre."]);
    expect(says(56, "memory")).toBe("Yang membatasi: RAM yang kosong.");
  });

  test("RAM shows only what is free, the whole sentence as its title; unread stays as it was", async () => {
    await draw();
    expect(markupOf(box)).toContain('title="8.0 GB free of 16.0 GB">8.0 GB free</>');
    await draw(view({ system: system({ mem: { ...system().mem, availableBytes: null } }) }));
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw(answer);
    expect(text()).toContain("Could not read it");
  });

  test("in Indonesian", async () => {
    setCurrentLang("id");
    await draw();
    expect(text()).toContain("GB kosong");
    expect(text()).not.toContain("GB Helper");
    expect(text()).toContain("1 berjalan, paling banyak 2 saat ini");
    expect(card.meta).toBe("CPU 42% · RAM 50%");
  });

  test("full on both, the folded line stays short; a part of macOS is named in plain words", async () => {
    const full = system({ cpuPct: 100, mem: { ...system().mem, availableBytes: 0 } });
    const top: MachineNow["top"] = { cpu: [{ who: { mac: "screen-sharing" }, pct: 11 }], memory: [] };
    await draw(view({ system: full, top }));
    expect(card.meta).toBe("CPU 100% · RAM 100%");
    expect(card.metaTitle).toBe("CPU 100% Busy · RAM 100% Almost full");
    expect(card.warn).toBe(true);
    expect(text()).toContain("screen sharing uses the most");
    setCurrentLang("id");
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw(answer);
    expect(text()).toContain("berbagi layar paling banyak memakainya");
  });

  test("processor use not read: a dash, and nothing is blamed on it", async () => {
    await draw(view({ system: system({ cpuPct: null, load: [20, 20, 20] }) }));
    expect(card.meta).toBe("CPU — · RAM 50%");
    expect(card.warn).toBe(false);
    expect(text()).not.toContain("The processor is at its limit");
    expect(text()).not.toContain("not slow");
  });

  test("the sentence never denies an orange figure: busy from 80 %, full from 90 %", () => {
    const says = (cpuPct: number, top: MachineNow["top"] = { cpu: [{ who: { group: "self" }, pct: 40 }], memory: [] }) =>
      slowLines(view({ system: system({ cpuPct, load: [3, 3, 3] }), top }));
    expect(says(79)).toEqual([{ level: "good", text: expect.stringContaining("not slow") }]);
    expect(says(85)).toEqual([{ level: "warn", text: "The processor is busy; claude-manager uses the most." }]);
    expect(says(85, null)).toEqual([{ level: "warn", text: "The processor is busy." }]);
    expect(says(92)).toEqual([{ level: "warn", text: "The processor is at its limit; claude-manager uses the most." }]);
  });

  test("slow causes name who, per platform; long names are cut", async () => {
    const name = "n".repeat(90);
    const low = system({ platform: "linux", cpuPct: 95, mem: { totalBytes: 16 * GB, availableBytes: 0.5 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 } });
    await draw(view({ system: low, top: { cpu: [{ who: { name }, pct: 60 }], memory: [] } }));
    expect(text()).toContain(`The processor is at its limit; ${name} uses the most.`);
    expect(text()).toContain("so the computer uses the disk instead");
    expect(markupOf(box)).toContain(`class="truncate" title="${name}"`);
  });

  test("a failed read keeps the old numbers, says so, and drops the slow line", async () => {
    setSystemTime(new Date(2027, 0, 1, 20, 0, 0));
    await draw();
    expect(text()).toContain("not slow");
    answer = new Error("down");
    setSystemTime(new Date(2027, 0, 1, 20, 5, 0));
    // Shown anew: the held numbers are drawn and read again.
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw(answer);
    expect(card.facts.fail).toBeTruthy();
    expect(card.warn).toBe(false);
    expect(text()).toContain("42%");
    expect(text()).not.toContain("not slow");
  });

  test("the folded line is the two numbers, the words in its tooltip; it warns, an old number does not", async () => {
    const low = { ...system().mem, availableBytes: 0.5 * GB };
    const both = { text: "CPU 97% · RAM 97%", full: "CPU 97% Busy · RAM 97% Almost full", hot: true };
    expect(foldedFact(system({ cpuPct: 97, load: [3, 3, 3], mem: low }))).toEqual(both);
    expect(foldedFact(system({ cpuPct: 22 }))).toEqual({ text: "CPU 22% · RAM 50%", full: "CPU 22% · RAM 50%", hot: false });
    expect(foldedFact(system({ cpuPct: null, load: [20, 20, 20], mem: low }))).toEqual({ text: "CPU — · RAM 97%", full: "CPU — · RAM 97% Almost full", hot: true });
    const line = (p: { meta: string; metaTitle?: string; warn?: boolean }) =>
      renderToStaticMarkup(createElement(DockCard, { id: "machine", title: "Machine", collapsed: true, onToggle: () => {}, ...p, children: null }));
    const hot = line({ meta: both.text, metaTitle: both.full, warn: true });
    expect(hot).toContain(`title="${both.full}"`);
    expect(hot).toContain("text-tone-warning-fg");
    const calm = line({ meta: "CPU 22% · RAM 50%" });
    expect(calm).toContain('title="CPU 22% · RAM 50%"');
    expect(calm).not.toContain("text-tone-warning-fg");
    setSystemTime(new Date(2027, 0, 1, 20, 0, 0));
    await draw(view({ system: system({ cpuPct: 97, load: [3, 3, 3] }) }));
    expect(card.warn).toBe(true);
    answer = new Error("down");
    setSystemTime(new Date(2027, 0, 1, 20, 5, 0));
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw(answer);
    expect([card.warn, card.meta, card.metaTitle]).toEqual([false, "CPU 97% · RAM 50%", "CPU 97% Busy · RAM 50%"]);
  });

  test("a held helper: the cause only when the reason above does not name it", () => {
    const at = new Date(2027, 0, 2, 8, 53).toISOString();
    const held = (by: "memory" | "processor", limit: MachineNow["helpers"]["limit"], here = 0) =>
      heldLine(view({ helpers: { ...view().helpers, limit, here, held: { at, by } } }));
    setCurrentLang("id");
    expect(held("processor", "processor", 2)).toBe("Satu helper ditahan pukul 08:53; manager menunggu satu selesai dulu.");
    expect(held("memory", "memory")).toBe("Satu helper ditahan pukul 08:53.");
    expect(held("memory", "memory-short")).toBe("Satu helper ditahan pukul 08:53.");
    expect(held("memory", "most")).toBe("Satu helper ditahan pukul 08:53 karena RAM kurang.");
    expect(held("memory", "processor")).toBe("Satu helper ditahan pukul 08:53 karena RAM kurang.");
    expect(held("processor", "memory", 1)).toBe("Satu helper ditahan pukul 08:53 karena prosesor terlalu sibuk; manager menunggu satu selesai dulu.");
    setCurrentLang("en");
    expect(held("processor", "most", 1)).toBe("A helper was held back at 08:53 because the processor was too busy; the manager waits for one to finish.");
    expect(heldLine(view())).toBeNull();
  });

  test("full RAM names who uses the most, when that is known; the app's own limit and the CPU list say what they are", async () => {
    const low = system({ mem: { ...system().mem, availableBytes: 0.5 * GB } });
    const ram = (top: MachineNow["top"]) => slowLines(view({ system: low, top }))[0]!.text;
    const full = "Memory is almost full, so the Mac uses the disk instead: that is slow.";
    expect(ram(null)).toBe(full);
    expect(ram({ cpu: [], memory: [] })).toBe(full);
    expect(ram({ cpu: [], memory: [{ who: { name: "Chrome" } }] })).toBe(`${full} Chrome uses the most.`);
    setCurrentLang("id");
    expect(ram({ cpu: [], memory: [{ who: { name: "Chrome" } }] })).toEndWith("itu lambat. Chrome paling banyak memakainya.");
    const most = view({ helpers: { ...view().helpers, limit: "most", here: 4 }, top: { cpu: [{ who: { name: "Safari" }, pct: 6 }], memory: [] } });
    expect(helperReason(most)).toBe("Itu batas tetap aplikasi ini, bukan karena mesin.");
    await draw(most);
    expect(text()).toContain("CPU semenit terakhir");
    setCurrentLang("en");
    expect(helperReason(most)).toBe("That is this app's own limit, not the machine's.");
  });

  test("a name that starts the RAM sentence has a capital; a program's and iCloud's own spelling stay", () => {
    const low = system({ mem: { ...system().mem, availableBytes: 0.5 * GB } });
    const ram = (who: NonNullable<MachineNow["top"]>["memory"][number]["who"]) =>
      slowLines(view({ system: low, top: { cpu: [], memory: [{ who }] } }))[0]!.text;
    expect(ram({ mac: "screen-sharing" })).toEndWith("that is slow. Screen sharing uses the most.");
    expect(ram({ mac: "icloud" })).toEndWith(". iCloud uses the most.");
    expect(ram({ group: "self" })).toEndWith(". claude-manager uses the most.");
    expect(ram({ name: "node" })).toEndWith(". node uses the most.");
    setCurrentLang("id");
    expect(ram({ mac: "screen-sharing" })).toEndWith("itu lambat. Berbagi layar paling banyak memakainya.");
    expect(ram({ name: "node" })).toEndWith(". node paling banyak memakainya.");
  });

  test("hidden it asks nothing", async () => {
    const data: DockData = {
      run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [], managerId: chat },
      session: { usedPct: null, costUsd: 0 }, board: null, onOpenBoard: () => {},
    };
    function Column() {
      useCards(data, (id: DockCardId) => id === "machine", true, false);
      return null;
    }
    flushSync(() => root.render(createElement(Column)));
    await settle();
    expect(asked).toEqual([]);
  });

  test("it stands after Connection, and a saved place stays", () => {
    expect(DOCK_CARD_IDS[DOCK_CARD_IDS.indexOf("connection") + 1]).toBe("machine");
    expect(DOCK_CARD_TITLES.machine).toBe("Machine");
    expect(orderCards(DOCK_CARD_IDS.filter((id) => id !== "machine"))).toEqual([...DOCK_CARD_IDS]);
    const placed = orderCards(["machine", "needs", "connection"]);
    expect(placed.indexOf("machine")).toBeLessThan(placed.indexOf("connection"));
  });
});
