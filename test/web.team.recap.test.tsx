import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { RecapList, recapRows, TeamRecap } from "../src/web/components/team.recap.tsx";
import { AnswerBody } from "../src/web/components/workspace.answer.tsx";
import type { Topic } from "../src/board/board.types.ts";
import { RequestOpenContext } from "../src/web/lib/request.open.ts";
import type { RecapItem, RecapOutcome } from "../src/web/lib/workspace.turn.ts";

// test-only fixtures
const item = (taskId: string, role: string, nick: string, outcome: RecapOutcome = "ok", files = 0): RecapItem => ({ taskId, role, nick, task: `Task ${taskId}`, outcome, files });
const MANY = [item("1", "coder", "Cody"), item("2", "tester", "Tess"), item("3", "coder", "Cody", "ok", 2), item("4", "tester", "Tess"), item("5", "writer", "Wren"), item("6", "writer", "Wren"), item("7", "scout", "Scout", "failed")];
const noop = () => {};
const list = (all: boolean, items: readonly RecapItem[] = MANY) => renderToStaticMarkup(<RecapList items={items} onOpen={noop} all={all} onAll={noop} />);
const shown = (html: string) => [...html.matchAll(/title="Task (\d+)"/g)].map((m) => m[1]);
const names = (html: string, nick: string) => html.split(`>${nick}</span>`).length - 1;

afterEach(() => setCurrentLang("en"));

describe("team recap", () => {
  test("each helper's tasks sit together, in order of first appearance, with the name once", () => {
    expect(recapRows(MANY, true).map((r) => r.taskId)).toEqual(["1", "3", "2", "4", "5", "6", "7"]);
    const html = list(true);
    expect(shown(html)).toEqual(["1", "3", "2", "4", "5", "6", "7"]);
    expect(["Cody", "Tess", "Wren", "Scout"].map((n) => names(html, n))).toEqual([1, 1, 1, 1]);
  });

  test("more than five: the first five and every failed one, then all on request", () => {
    const folded = renderToStaticMarkup(<TeamRecap items={MANY} onOpen={noop} />);
    expect(shown(folded)).toEqual(["1", "3", "2", "4", "5", "7"]);
    expect(folded).toContain("Show all 7");
    expect(folded).toContain('aria-expanded="false"');
    expect(list(true)).toContain("Show fewer");
  });

  test("five or fewer, or nothing left to hide: no button", () => {
    expect(list(false, MANY.slice(0, 5))).not.toContain("aria-expanded");
    expect(list(false, [...MANY.slice(0, 5), item("8", "scout", "Scout", "failed")])).not.toContain("aria-expanded");
  });

  test("the request stands once over the rows when it is the same for all, else under each row it is known for, outside the row's button", () => {
    const login: Topic = { id: 1, name: "Login page", hue: 1, steps: [], runs: [] };
    const sleep: Topic = { id: 2, name: "Sleep report", hue: 0, steps: [], runs: [] };
    const draw = (...of: (Topic | undefined)[]) => renderToStaticMarkup(
      <RequestOpenContext.Provider value={noop}><RecapList items={of.map((topic, i) => ({ ...MANY[i]!, topic }))} onOpen={noop} all onAll={noop} /></RequestOpenContext.Provider>);
    const opens = (html: string) => [...html.matchAll(/aria-label="Open details: ([^"]+)"/g)].map((m) => m[1]);
    const same = draw(login, login);
    expect(opens(same)).toEqual(["Login page"]);
    expect(same.indexOf("Login page")).toBeLessThan(same.indexOf("<ul"));
    const mixed = draw(login, sleep, undefined);
    expect(opens(mixed)).toEqual(["Login page", "Sleep report"]);
    expect(mixed.indexOf("Login page")).toBeGreaterThan(mixed.indexOf("<ul"));
    let depth = 0;
    for (const tag of mixed.match(/<\/?button/g)!) expect((depth += tag === "<button" ? 1 : -1)).toBeLessThan(2);
    expect(opens(draw(undefined, undefined))).toEqual([]);
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const html = list(false);
    expect(html).toContain("Rekap tim: 7 tugas, 1 gagal");
    expect(html).toContain("Tampilkan semua (7)");
    expect(html).toContain('aria-label="Cody · Task 3 · selesai · 2 file. Buka tampilan langsung Cody"');
    expect(list(true)).toContain("Tampilkan lebih sedikit");
  });

  test("a row without a button still tells a screen reader whose it is", () => {
    const html = renderToStaticMarkup(<TeamRecap items={MANY.slice(0, 3)} />);
    expect(html).not.toContain("<button");
    expect(html).toContain('<span class="sr-only">Cody</span>');
  });

  test("under an answer it comes before the closing card, each in its own block", () => {
    const card = { state: "done", done: ["Shipped"], debt: [], next: [], open: 0 } as never;
    const ends = { proof: [], look: null, risk: null, recap: MANY.slice(0, 2), card, summary: "", foot: { tools: [] } };
    const html = renderToStaticMarkup(<AnswerBody answer={{ parts: [], pictures: {} as never, ends }} crew={{} as never} groups={[]} />);
    expect(html).toMatch(/<\/section><div class="min-w-0"><details aria-label="Closing card"/);
    expect(html.indexOf('aria-label="Team recap"')).toBeLessThan(html.indexOf('aria-label="Closing card"'));
  });
});
