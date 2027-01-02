import { beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SystemMessage } from "../src/web/components/chat.system.tsx";
import { TidyScene, type TidyProps } from "../src/web/components/tidy.scene.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { installTinyDom } from "./tiny.dom.helpers.ts";

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const draw = (p: Partial<TidyProps> = {}) => renderToStaticMarkup(<TidyScene at={ago(42)} line={<div data-thin />} {...p} />);
const amel = { name: "Amel", animal: "amel" };
const inId = (run: () => void) => {
  setCurrentLang("id");
  try { run(); } finally { setCurrentLang("en"); }
};

describe("the scene of a memory being tidied", () => {
  test("names the manager, counts the time, and says what is kept", () => inId(() => {
    const out = draw({ self: amel });
    expect(out).toContain('role="status" aria-label="Amel sedang merapikan ingatan"');
    for (const text of ["42 dtk", "Obrolan panjang", "Diambil intinya", "Tersimpan rapi", "Biasanya 1–2 menit. Anda bisa terus menulis.", "Keputusan dan permintaan Anda diingat"]) expect(out).toContain(text);
    expect(out).toContain('data-animal="amel"');
    expect(out).not.toContain("<text");
    expect(out).not.toContain("<progress");
  }));

  test("without a manager: a title without a name and the house face", () => {
    const out = draw();
    expect(out).toContain('aria-label="Tidying this chat&#x27;s memory"');
    expect(out).toContain('data-m="working"');
    expect(out).not.toContain("data-animal");
  });

  test("an old manager's animal stands in the same place; an unknown id gets the house face", () => {
    expect(draw({ self: { name: "otto", animal: "otter" } })).toContain('data-animal="otter"');
    expect(draw({ self: { name: "x", animal: "no-such" } })).toContain('data-m="working"');
  });

  test("admits it is slow from 150 s on", () => {
    expect(draw({ at: ago(149) })).toContain("Usually 1–2 minutes");
    expect(draw({ at: ago(151) })).toContain("A little longer than usual");
  });

  test("after 10 minutes only the thin line is left", () => {
    expect(draw({ at: ago(600) })).toBe('<div data-thin="true"></div>');
  });

  test("no time draws the card without a time", () => {
    const out = draw({ at: null });
    expect(out).toContain('role="status"');
    expect(out).not.toContain("tabular-nums");
  });

  test("a long name is cut on one line and the time keeps its place", () => {
    const out = draw({ self: { name: "N".repeat(60), animal: "amel" } });
    expect(out).toMatch(/<b class="min-w-0 truncate[^"]*">N{60} is tidying/);
    expect(out).toContain("flex-none text-xs whitespace-nowrap");
  });

  const sheet = () => Bun.file(new URL("../src/web/components/tidy.scene.css", import.meta.url)).text();

  test("all movement waits for a reader who did not ask for less of it", async () => {
    const css = await sheet();
    const still = css.slice(0, css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(still).not.toMatch(/animation(-name)?:/);
    // Still: nothing in flight, and the shelf's cards are not hidden, so it stands filled.
    expect(still).toContain(".tidy-c, .tidy-slot { opacity: 0; }");
    expect(still).not.toMatch(/\.tidy-(first|next)/);
  });

  test("the shelf starts empty, fills once, then never empties: its loop ends on the picture it began with", async () => {
    const out = draw();
    const cards = [...out.matchAll(/<g class="(tidy-\w+)" transform="translate\(334 (-?\d+)\)"><g class="(tidy-first|tidy-next)"/g)]
      .map((m) => ({ tone: m[1], y: Number(m[2]), once: m[3] === "tidy-first" }));
    expect(cards.map((c) => c.y)).toEqual([-47, -17, 13, 43, 73, 103]);
    expect(cards.filter((c) => c.once).map((c) => c.y)).toEqual([43, 73, 103]);
    // Moved three rows down, the three upper cards must look like the three that started in the frame.
    expect(cards.slice(0, 3).map((c) => c.tone)).toEqual(cards.slice(3).map((c) => c.tone));
    const css = await sheet();
    expect(css).toContain("92.2%, 100% { transform: translateY(90px); }");
    expect(css).toContain(".tidy-first { animation: tidy-land var(--loop) var(--at) 1 both; }");
    expect(css).toContain(".tidy-shelf { animation: tidy-shelf var(--loop) var(--loop) infinite; }");
  });

  test("open work is not ticked off, and the face has no ring", async () => {
    const out = draw({ self: amel });
    expect(out).not.toContain("tidy-tick");
    expect(out).not.toContain("M4 12.5l5 5L20 6.5");
    // Shelf (two of the six rows), ghost, flying card and the line below share the one sign.
    expect(out.split("M10.1 2.182a10 10 0 0 1 3.8 0")).toHaveLength(5 + 1);
    expect(await sheet()).toContain(".tidy-face .mg-ring { display: none; }");
  });
});

describe("in the chat", () => {
  const props = { text: "Compacting", role: "notice", system: "compacting", at: ago(5) } as const;

  beforeAll(async () => {
    // The first draw asks for the scene; the thin line stands until it is there.
    const undo = installTinyDom();
    const root = createRoot(document.createElement("div"));
    flushSync(() => root.render(<SystemMessage {...props} />));
    await import("../src/web/components/tidy.scene.tsx");
    await Bun.sleep(20);
    flushSync(() => root.unmount());
    await Bun.sleep(20);
    undo();
  });

  test("the running row shows the scene with this chat's manager", () => {
    expect(renderToStaticMarkup(<SystemMessage {...props} ctx={{ self: amel }} />)).toContain("Amel is tidying this chat&#x27;s memory");
  });

  test("the chat shows the scene alone: no thinking line, speaker line or empty row under it", () => {
    const view = [{ type: "user", uuid: "u1", text: "hi" }, { type: "system", kind: "compacting", text: "Compacting" }, { type: "user", uuid: "u2", text: "and this" }]
      .reduce((v, ev) => reduceView(v, ev as never), emptyView());
    const earlier = { items: [], before: null, loading: false, error: null } as never;
    const out = renderToStaticMarkup(<ChatThread view={view} earlier={earlier} onLoadEarlier={() => {}} hasTranscript={false} pending={[]} onDismissPending={() => {}} running crew={{ speaker: { role: "manager", nickname: "Amel", title: "Manager", manager: true } }} />);
    expect(out).toContain("Amel is tidying this chat&#x27;s memory");
    expect(out).not.toContain("Thinking");
    expect(out).not.toContain("min-h-6\">");
    expect(out).not.toContain(">Manager<");
  });
});
