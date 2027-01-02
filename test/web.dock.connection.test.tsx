import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { meterTokens } from "../src/claude/connection.tokens.ts";
import type { ConnEntryView, ConnMeter } from "../src/claude/connections.types.ts";
import type { CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { useConnectionCard } from "../src/web/components/workspace.dock.connection.tsx";
import { useCards, type DockData } from "../src/web/components/workspace.dock.data.tsx";
import { orderCards, parseHidden } from "../src/web/lib/workspace.dock.order.ts";
import { placeOf, weightOf } from "../src/web/lib/workspace.dock.rule.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES, dockTitles, type DockCardId } from "../src/web/lib/workspace.layout.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures: local times, so that the clock words do not depend on the machine's zone
const NOW = new Date(2027, 0, 1, 20, 0, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const entry = (over: Partial<ConnEntryView> = {}): ConnEntryView => ({
  id: "c1", name: "Work proxy", kind: "token", baseUrl: "https://proxy.example.com", fingerprint: null, tokenSetAt: iso(NOW), expiresOn: null,
  api: "anthropic", models: null, expiresInDays: null, health: { status: "ok" } as ConnEntryView["health"], connected: true, lastOk: null, lastError: null,
  expiredAt: null, usedBy: { host: true, managers: [], workers: [] }, quota: "unknown", duplicateOf: null, ...over,
});
const quota = (over: Partial<NonNullable<ConnMeter["quota"]>> = {}): NonNullable<ConnMeter["quota"]> => ({
  used: 8_718_842, limit: 10_000_000, left: 1_281_158, usedPct: 87, at: iso(NOW - 8_000), perHour: 420_000, emptyAt: iso(new Date(2027, 0, 1, 21, 40).getTime()), ...over,
});
const meter = (over: Partial<ConnMeter> = {}): ConnMeter => ({ entry: entry(), inUse: true, told: "quota", quota: quota(), central: {}, ...over });

const answers = new Map<string, ConnMeter | Error>();
const asked: string[] = [];
const fake = async (url: unknown) => {
  const at = new URL(String(url), "http://localhost");
  if (at.pathname !== "/api/claude/connections/meter") return Response.json(at.pathname === "/api/session" ? { token: "test" } : { error: "not here" }, { status: at.pathname === "/api/session" ? 200 : 404 });
  const chat = at.searchParams.get("chat")!;
  asked.push(chat);
  const answer = answers.get(chat);
  if (!answer) return new Promise<Response>(() => {}); // still out
  return answer instanceof Error ? Response.json({ error: answer.message }, { status: 500 }) : Response.json(answer);
};

const realFetch = globalThis.fetch;
let restore = () => {};
let box: HTMLElement;
let root: Root;
let card: CardView & { connection?: "out" | "almost" | "trouble" | null };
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
beforeEach(() => { setSystemTime(NOW); answers.clear(); asked.length = 0; chat = `chat-${++n}`; box = tinyBox(); root = createRoot(box); });
afterEach(() => { flushSync(() => root.unmount()); setCurrentLang("en"); setSystemTime(); });

function Card({ on, id }: { on: boolean; id?: string }) {
  card = useConnectionCard(on, id);
  return createElement("div", null, card.body);
}
const settle = async () => { await Bun.sleep(5); flushSync(() => {}); };
const draw = async (id: string | undefined = chat, on = true) => { flushSync(() => root.render(createElement(Card, { on, id }))); await settle(); };
const shows = async (m: ConnMeter) => { answers.set(chat, m); await draw(); };
const html = () => markupOf(box);
/** The words on screen, a space between elements. */
// A tag may hold ">" inside a quoted attribute (Tailwind's `[&>svg]`), so the quotes are read whole.
const TAG = /<(?:"[^"]*"|[^>"])*>/g;
const text = () => html().replace(TAG, " ").replace(/\s+/g, " ").trim();
/** The words of each paragraph and line, joined as the page draws them. */
const plain = () => html().replace(TAG, "");

describe("the card with a quota", () => {
  test("case 1: percent, what is left, used of total with exact numbers in the title, speed, run-out, warning colour", async () => {
    await shows(meter());
    expect(text()).toContain("87% used 1.28M left");
    expect(text()).toContain("8.72M of 10M tokens");
    expect(html()).toContain('title="8,718,842 of 10,000,000 tokens"');
    expect(text()).toContain("Speed 420k an hour");
    expect(text()).toContain("Runs out around 21:40");
    expect(text()).toContain("updated 8s ago");
    expect(text()).toContain("Work proxy Connected");
    expect(text()).not.toContain("almost used up");
    expect(text()).not.toContain("once this chat starts");
    expect(html()).toMatch(/<SPAN class="text-2xl[^"]*tabular-nums[^"]*text-tone-warning-fg">87%/);
    expect(html()).toMatch(/<DIV aria-label="used"[^>]*aria-valuenow="87"[^>]*role="meter"/);
    expect(html()).toContain('href="#/settings/claude-code?focus=claude-connections"');
    expect(card.meta).toBe("87% · 1.28M left");
    expect(card.facts).toMatchObject({ content: true, still: true, absent: false });
    expect(weightOf("connection", card.facts)).toBe("block");
    expect(placeOf(card.facts, true)).toBe("card");
  });

  test("case 2: nothing used is 0%, an empty bar and no speed", async () => {
    await shows(meter({ quota: quota({ used: 0, left: 10_000_000, usedPct: 0, perHour: 0, emptyAt: null }) }));
    expect(text()).toContain("0% used 10M left");
    expect(text()).toContain("0 of 10M tokens");
    expect(text()).toContain("Speed nothing in the last hour");
    expect(text()).not.toContain("Runs out");
    expect(html()).toContain('aria-valuenow="0"');
  });

  test("case 3: all of it used says so in danger colour, with no run-out time", async () => {
    await shows(meter({ quota: quota({ used: 10_000_000, left: 0, usedPct: 100 }) }));
    expect(text()).toContain("100% used used up 0 left");
    expect(text()).not.toMatch(/Speed|Runs out/);
    expect(html()).toMatch(/<SPAN class="text-2xl[^"]*text-tone-danger-fg">100%/);
    // Its last call went well, yet it cannot take the next one.
    expect(text()).toContain("Work proxy Tokens used up");
    expect(text()).not.toContain("Connected");
    expect(text()).toContain("Use another connection");
    expect(text()).not.toContain("All connections");
    expect(card.connection).toBe("out");
  });

  test("from 95% it says almost used up; a speed and an end not yet known are being worked out", async () => {
    await shows(meter({ quota: quota({ usedPct: 95, perHour: null, emptyAt: null }) }));
    expect(text()).toContain("95% used almost used up");
    expect(text()).toContain("Speed being worked out Runs out being worked out");
    expect(text()).toContain("Work proxy Connected");
    expect(card.connection).toBe("almost");
  });

  test("folded, it warns where the open card colours the number, never for an old or missing one", async () => {
    const warns = async (m: Partial<ConnMeter>) => {
      chat = `${chat}-w`;
      await shows(meter(m));
      return card.warn;
    };
    expect(await warns({})).toBe(true);
    expect(await warns({ quota: quota({ usedPct: 79 }) })).toBe(false);
    expect(await warns({ quota: quota({ used: 10_000_000, left: 0, usedPct: 100 }) })).toBe(true);
    expect(await warns({ told: "late" })).toBe(false);
    expect(await warns({ told: "unlimited", quota: null })).toBe(false);
    expect(await warns({ told: "untold", quota: null, entry: entry({ kind: "login", baseUrl: null }) })).toBe(false);
  });

  test("the headline is told of a shortage only by numbers that still hold", async () => {
    const short = async (told: ConnMeter["told"], over: Partial<NonNullable<ConnMeter["quota"]>>) => {
      chat = `${chat}-${told}`;
      await shows(meter({ told, quota: quota({ left: 0, usedPct: 100, ...over }) }));
      return card.connection;
    };
    expect(await short("quota", { left: 510_000, usedPct: 94.9 })).toBeNull();
    for (const told of ["paused", "untold", "unlimited"] as const) expect([told, await short(told, {})]).toEqual([told, null]);
    expect(await short("late", { at: iso(NOW - 10 * 60_000) })).toBe("out"); // it fell silent a moment ago: no more tokens came back
    expect(await short("late", { left: 384_000, usedPct: 96, at: iso(NOW - 10 * 60_000) })).toBe("almost");
    expect(await short("late", { at: iso(NOW - 2 * 3_600_000) })).toBe("trouble"); // too long ago to say how many are left
  });

  test("a connection that does not work or answer is not calm; one missed look, or a call that went well since, is no trouble", async () => {
    const says = async (m: Partial<ConnMeter>) => {
      chat = `${chat}-x`;
      await shows(meter(m));
      return card.connection;
    };
    const old = quota({ at: iso(NOW - 10 * 60_000) });
    expect(await says({ told: "late", quota: old })).toBe("trouble");
    expect(await says({ told: "late", quota: null })).toBe("trouble");
    expect(await says({ told: "late", quota: quota({ at: iso(NOW - 60_000) }) })).toBeNull();
    expect(await says({ told: "late", quota: old, entry: entry({ lastOk: iso(NOW - 30_000) }) })).toBeNull();
    expect(await says({ entry: entry({ health: { status: "dead", reason: "billing" } as ConnEntryView["health"] }) })).toBe("trouble");
    expect(await says({ told: "unlimited", quota: null })).toBeNull();
    expect(await says({ told: "paused", quota: old, entry: entry({ paused: true }) })).toBeNull();
  });

  test("the last real call with its time; a state worse than connected keeps its own badge", async () => {
    await shows(meter({ entry: entry({ lastOk: iso(new Date(2027, 0, 1, 18, 58).getTime()) }) }));
    expect(plain()).toContain("Last real call: ok at 18:58");
    chat = `${chat}-a`;
    await shows(meter());
    expect(plain()).not.toContain("Last real call"); // none yet: the badge says so
    chat = `${chat}-b`;
    await shows(meter({ told: "late", entry: entry({ health: { status: "dead", reason: "billing" } as ConnEntryView["health"] }) }));
    expect(text()).toContain("Work proxy No balance left");
    expect(text()).not.toContain("Not answering");
  });

  test("a reading of this moment is just now", async () => {
    await shows(meter({ quota: quota({ at: iso(NOW - 2_000) }) }));
    expect(text()).toContain("updated just now");
  });

  test("the run-out day within a week, and beyond it", async () => {
    await shows(meter({ quota: quota({ emptyAt: iso(new Date(2027, 0, 4, 9, 0).getTime()) }) }));
    expect(text()).toContain("Runs out around Mon 4 Jan 09:00");
    chat = `${chat}-b`;
    await shows(meter({ quota: quota({ emptyAt: iso(new Date(2027, 1, 4, 9, 0).getTime()) }) }));
    expect(text()).toContain("Runs out in more than a week");
  });

  test("central windows, who uses it, and the next chat", async () => {
    const workers = ["a", "b", "c"].map((id) => ({ id, name: id, managerId: chat }));
    const managers = [chat, "x", "y"].map((id) => ({ id, name: id }));
    const at = iso(NOW);
    await shows(meter({
      inUse: false, entry: entry({ usedBy: { host: true, managers, workers: [...workers, { id: "d", name: "d", managerId: "x" }] } }),
      central: { fiveHour: { pct: 42, resetsAt: iso(new Date(2027, 0, 1, 22, 10).getTime()), at }, sevenDay: { pct: 12, resetsAt: iso(new Date(2027, 0, 4, 9, 0).getTime()), at } },
    }));
    expect(plain()).toContain("Limits of the central account5 hours · refills 22:1042%");
    expect(plain()).toContain("7 days · refills Mon 4 Jan12%");
    expect(plain()).toContain("Used by this chat · 3 helpers · 2 other chats");
    expect(plain()).toContain("used once this chat starts");
    expect(html().match(/role="meter"/g)).toHaveLength(3);
  });

  test("an absent window and an empty part are left out", async () => {
    await shows(meter({ entry: entry({ usedBy: { host: true, managers: [{ id: "x", name: "x" }], workers: [] } }), central: { sevenDay: { pct: 12, resetsAt: null, at: iso(NOW) } } }));
    expect(plain()).toContain("Limits of the central account7 days12%");
    expect(plain()).not.toContain("5 hours");
    expect(plain()).not.toContain("refills");
    expect(plain()).toContain("Used by 1 other chat");
    expect(plain()).not.toContain("this chat");
    expect(plain()).not.toContain("helper");
  });

  test("a late proxy keeps the numbers and says from when", async () => {
    await shows(meter({ told: "late", quota: quota({ at: iso(new Date(2027, 0, 1, 19, 43).getTime()) }), central: { fiveHour: { pct: 96, resetsAt: null, at: iso(NOW) } } }));
    expect(plain()).toContain("87%");
    expect(plain()).toContain("numbers from 19:43");
    expect(html()).not.toContain("text-tone-danger-fg");
    expect(plain()).not.toContain("updated");
    // Old numbers raise no alarm, and the badge does not say that all is well.
    expect(text()).toContain("Work proxy Not answering, trying again");
    expect(html()).toMatch(/<SPAN class="text-2xl[^"]*text-muted-foreground">87%/);
  });

  test("a paused connection keeps its last numbers, without a speed or a run-out time", async () => {
    await shows(meter({ told: "paused", quota: quota({ at: iso(new Date(2027, 0, 1, 19, 43).getTime()) }) }));
    expect(text()).toContain("87% used 1.28M left");
    expect(plain()).toContain("numbers from 19:43");
    expect(text()).not.toMatch(/Speed|Runs out/);
  });

  test("a run-out time that has passed is not said", async () => {
    await shows(meter({ told: "late", quota: quota({ emptyAt: iso(NOW - 60_000) }) }));
    expect(text()).toContain("Speed 420k an hour");
    expect(text()).not.toContain("Runs out");
  });

  test("79.6% is 79% in the plain colour: cut like Settings and the warnings", async () => {
    await shows(meter({ quota: quota({ usedPct: 79.6 }), central: { fiveHour: { pct: 94.9, resetsAt: null, at: iso(NOW) } } }));
    expect(html()).toMatch(/<SPAN class="text-2xl[^"]*text-foreground">79%/);
    expect(plain()).toContain("5 hours94%");
    expect(card.meta).toContain("79% · ");
  });

  test("Indonesian words and number forms", async () => {
    setCurrentLang("id");
    await shows(meter());
    expect(text()).toContain("87% terpakai sisa 1,28 jt");
    expect(text()).toContain("8,72 jt dari 10 jt token");
    expect(text()).toContain("Kecepatan 420 rb per jam");
    expect(text()).toContain("Habis sekitar");
    expect(text()).toContain("diperbarui 8 detik lalu");
    expect(text()).toContain("Semua koneksi");
    expect(text()).not.toMatch(/\b(used|left|tokens|updated|hour|All connections|Connected)\b/);
    expect(card.meta).toBe("87% · sisa 1,28 jt");
    expect(dockTitles().connection).toBe("Koneksi");
  });
});

describe("case 4: without a quota it is a tile with one line and no bar", () => {
  const cases: [string, Partial<ConnMeter>, string][] = [
    ["unlimited", { told: "unlimited", quota: null }, "no token limit"],
    ["untold", { told: "untold", quota: null }, "this connection does not report its token use"],
    ["login", { told: "untold", quota: null, entry: entry({ kind: "login", baseUrl: null }) }, "Claude login: its limits are in Usage"],
    ["paused before any number", { told: "paused", quota: null, entry: entry({ paused: true }) }, "this connection is paused"],
    ["late before any number", { told: "late", quota: null }, "the connection does not answer"],
  ];
  for (const [name, over, line] of cases) {
    test(name, async () => {
      await shows(meter(over));
      expect(card.meta).toBe(line);
      expect(text()).toContain(line);
      expect(html()).not.toContain('role="meter"');
      expect(text()).not.toContain("%");
      expect(weightOf("connection", card.facts)).toBe("tile");
      expect(placeOf(card.facts, true)).toBe("line");
    });
  }

  test("the central account is shown also where no tokens are counted", async () => {
    await shows(meter({ told: "unlimited", quota: null, central: { fiveHour: { pct: 91, resetsAt: null, at: iso(NOW) } } }));
    expect(plain()).toContain("no token limit");
    expect(plain()).toContain("Limits of the central account5 hours91%");
    expect(html().match(/role="meter"/g)).toHaveLength(1);
  });

  test("no list entry, or no chat, is no card at all", async () => {
    await shows(meter({ entry: null, quota: null }));
    expect(text()).toBe("");
    expect(placeOf(card.facts, true)).toBe("none");
    asked.length = 0;
    flushSync(() => root.render(createElement(Card, { on: true, id: undefined })));
    await settle();
    expect(asked).toEqual([]);
    expect(placeOf(card.facts, true)).toBe("none");
  });
});

describe("reading", () => {
  test("case 5: a failed read after a good one keeps the numbers and says so", async () => {
    await shows(meter());
    answers.set(chat, new Error("proxy broke"));
    await card.retry?.();
    flushSync(() => root.unmount());
    root = createRoot(box = tinyBox());
    await draw();
    expect(text()).toContain("87%");
    expect(text()).toContain("Couldn't check the connection. This may be old.");
    expect(card.facts.fail?.offline).toBe(false);
    expect(card.facts.content).toBe(true);
    expect(card.warn).toBe(false); // 87%, but not from now
  });

  test("case 5: a failed first read is the card's usual failure, with a way to try again", async () => {
    answers.set(chat, new Error("proxy broke"));
    await draw();
    expect(text()).toContain("Couldn't check the connection. Try again");
    expect(placeOf(card.facts, true)).toBe("card");
    answers.set(chat, meter());
    press(box, "Try again");
    await settle();
    expect(text()).toContain("87%");
    expect(text()).not.toContain("Couldn't check");
  });

  test("case 6: another chat never shows this one's numbers", async () => {
    await shows(meter());
    const seen: string[] = [];
    flushSync(() => root.render(createElement(Card, { on: true, id: `${chat}-other` })));
    seen.push(text(), card.meta ?? "");
    await settle();
    seen.push(text(), card.meta ?? "");
    expect(seen.join(" ")).not.toContain("87%");
    expect(asked).toContain(`${chat}-other`);
    expect(card.facts.loading).toBe(true);
  });

  test("case 9: hidden, it asks nothing; shown, it asks for this chat", async () => {
    const data: DockData = {
      run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [], managerId: chat },
      session: { usedPct: null, costUsd: 0 }, board: null, onOpenBoard: () => {},
    };
    function Column({ hidden }: { hidden: boolean }) {
      card = useCards(data, (id: DockCardId) => hidden || id !== "connection", true, false).cards.connection;
      return null;
    }
    flushSync(() => root.render(createElement(Column, { hidden: true })));
    await settle();
    expect(asked).toEqual([]);
    flushSync(() => root.render(createElement(Column, { hidden: false })));
    await settle();
    expect(asked).toEqual([chat]);
  });

  test("nothing of it is kept over a reload", () => {
    expect(ruleOf("card:connection")).toBe("never");
  });
});

describe("case 7: long names", () => {
  test("the name is cut, in full in the title with the host, and every row may wrap or shrink", async () => {
    const name = "n".repeat(80);
    const host = `${"h".repeat(48)}.example.com`;
    await shows(meter({ entry: entry({ name, baseUrl: `https://${host}` }) }));
    expect(html()).toContain(`class="max-w-full min-w-0 truncate text-sm font-medium" title="${name} · ${host}"`);
    expect(plain()).not.toContain(host);
  });
});

describe("case 8: its place", () => {
  test("after Since you left by default and in an order saved before it, and a saved hide list stays", () => {
    expect(DOCK_CARD_IDS[DOCK_CARD_IDS.indexOf("since") + 1]).toBe("connection");
    expect(DOCK_CARD_TITLES.connection).toBe("Connection");
    const before = DOCK_CARD_IDS.filter((id) => id !== "connection");
    expect(orderCards(before)).toEqual([...DOCK_CARD_IDS]);
    const moved = orderCards(["needs", "work", "since", "notes"]);
    expect(moved[moved.indexOf("since") + 1]).toBe("connection");
    expect(parseHidden(["telegram", "notes"])).toEqual(["notes", "telegram"]);
  });
});

test("token numbers: two decimals from a million on, thousands in whole", () => {
  expect([842_000, 999_600, 1_281_158, 8_718_842, 10_000_000].map((n) => meterTokens(n, "en"))).toEqual(["842k", "1M", "1.28M", "8.72M", "10M"]);
  expect(meterTokens(1_500_000, "id")).toBe("1,5 jt");
});
