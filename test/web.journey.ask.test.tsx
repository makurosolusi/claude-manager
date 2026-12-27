import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { PointingChip, SentText } from "../src/web/components/pointing.chip.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { getFocusPick, setFocusPick, splitPointing, takeFocusLine } from "../src/web/lib/companion.focus.ts";
import { taskWhy } from "../src/web/lib/host.words.ts";
import { progressOf, rowName } from "../src/web/lib/workspace.journey.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// T-1271: any request of the progress card can be asked about with one click.
const NOW = Date.now();
const TITLE = 'Video button: "beside" the camera';
const journey = (requestId: number, title: string): Journey => ({
  requestId, title, asked: "", askedAt: NOW, state: "working",
  steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: NOW + requestId, // the newest first: #496 leads
});
const journeys = [journey(496, TITLE), journey(2, "Fix /Users/me/secret/footer.ts")];
const LINE = `Owner is pointing at: task "Video button: 'beside' the camera" on /workspace (ref task:T-496)`;

type Node = { childNodes: Node[] };
type Props = { "aria-label"?: string; value?: string; children?: unknown; onClick?: () => void; onChange?: (e: unknown) => void } & Record<string, unknown>;
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Props | undefined;
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];

const g = globalThis as Record<string, unknown>;
// The descriptor, not the value: putting back a missing `location` as undefined would leave `"location" in globalThis` true.
const before = { location: Object.getOwnPropertyDescriptor(g, "location"), fetch: g.fetch };
let restore = () => {};
let box: HTMLElement;
let root: Root;
beforeAll(() => { restore = installTinyDom(); g.location = { hash: "#/workspace?chat=a" }; });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  restore();
  g.fetch = before.fetch;
  if (before.location) Object.defineProperty(g, "location", before.location);
  else delete g.location;
});
beforeEach(() => { setFocusPick(null); box = tinyBox(); root = createRoot(box); });
afterEach(() => { flushSync(() => root.unmount()); setFocusPick(null); setCurrentLang("en"); });

const nodes = () => all(box as unknown as Node);
const labelled = (label: string) => nodes().filter((n) => propsOf(n)?.["aria-label"] === label);
const worded = (text: string) => nodes().find((n) => [propsOf(n)?.children].flat().includes(text) && propsOf(n)?.onClick)!;

describe("Ask on the progress card", () => {
  test("points at the request and opens the box, without choosing the row; another row replaces it", () => {
    let opened = 0;
    flushSync(() => root.render(createElement(JourneyCard, { chatId: "ask", journeys, hidePaths: false, defaultOpen: true, onAsk: () => void opened++ })));
    const [row, details] = labelled(`Ask about: ${TITLE}`); // the row's (hidden on phones), then the details'
    const classes = (n: Node) => String(propsOf(n)!.className).split(" ");
    expect(classes(row!)).toContain("max-sm:hidden");
    expect(classes(row!)).not.toContain("sm:hidden");
    expect(classes(details!)).not.toContain("max-sm:hidden");
    expect(classes(details!)).toContain("sm:hidden"); // phones only: wider screens have the row's
    expect(propsOf(details!)!.className).toContain("max-sm:min-h-11");
    flushSync(() => propsOf(row!)!.onClick!());
    expect(opened).toBe(1);
    expect(getFocusPick()).toEqual({ ref: "task:T-496", role: "task", label: 'Video button: "beside" the camera', route: "/workspace", from: "alt" });
    expect(markupOf(box)).not.toContain('aria-pressed="true"');
    propsOf(labelled("Ask about: Fix /Users/me/secret/footer.ts")[0]!)!.onClick!();
    expect(getFocusPick()!.ref).toBe("task:T-2");
    // The row's button is a sibling of the row's own, never inside it.
    for (const n of nodes().filter((x) => propsOf(x)?.["aria-pressed"] !== undefined)) expect(all(n).some((c) => propsOf(c)?.["aria-label"]?.startsWith("Ask about"))).toBe(false);
  });

  test("not there without onAsk, on the folded line, or when the dashboard is read-only", async () => {
    const html = () => renderToStaticMarkup(<JourneyCard journeys={journeys} hidePaths={false} onAsk={() => {}} />);
    expect(html()).toContain("Ask about: ");
    expect(renderToStaticMarkup(<JourneyCard journeys={journeys} hidePaths={false} />)).not.toContain("Ask about: ");
    g.fetch = async () => Response.json({ write: false, token: "t" });
    resetSession();
    try {
      await loadSession();
      expect(html()).not.toContain("Ask about: ");
    } finally {
      resetSession();
      g.fetch = before.fetch;
    }
  });
});

describe("the chip and the quick questions", () => {
  const attach = { items: [], notice: null, failed: false, uploading: false, rootId: undefined, add: async () => {}, remove() {}, clear() {} };
  const pointAt = () => setFocusPick({ ref: "task:T-496", role: "task", label: TITLE, route: "/workspace", from: "alt" });

  test("a quick question is sent once with the task line, as a question, and the draft stays", () => {
    const sent: unknown[][] = [];
    const onSend = (text: string, images: unknown[], question?: boolean) => { sent.push([text, images, question, takeFocusLine(text, false)]); };
    flushSync(() => root.render(createElement(WorkspaceComposer, { managerId: "m1", onSend, working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, attach: attach as never, placeholder: "Reply" })));
    const textarea = () => nodes().map(propsOf).find((p) => p?.role === "combobox")!;
    flushSync(() => textarea().onChange!({ target: { value: "my draft" } }));
    flushSync(pointAt);
    expect(markupOf(box)).toContain("About");
    const press = propsOf(worded("Where does it stand?"))!.onClick!;
    flushSync(() => { press(); press(); });
    expect(sent).toEqual([["Where does it stand?", [], true, LINE]]);
    expect(textarea().value).toBe("my draft");
    expect(markupOf(box)).not.toContain("Where does it stand?");
  });

  test("no quick questions while the box cannot send, nor for another kind of pick", () => {
    pointAt();
    const blocked = renderToStaticMarkup(createElement(WorkspaceComposer, { managerId: "m1", onSend() {}, working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, attach: attach as never, placeholder: "Reply", blockedReason: "stopped" }));
    expect(blocked).toContain("About:</span> ");
    expect(blocked).not.toContain("Where does it stand?");
    setFocusPick({ ref: "button:Save", role: "button", label: "Save", route: "/x", from: "alt" });
    expect(renderToStaticMarkup(<PointingChip onAsk={() => {}} />)).not.toContain("Where does it stand?");
  });

  test("the chip and the sent bubble read About / Tentang, paths masked; the sent line is unchanged", () => {
    setFocusPick({ ref: "task:T-2", role: "task", label: "Fix /Users/me/secret/footer.ts", route: "/workspace", from: "alt" });
    const chip = renderToStaticMarkup(<PointingChip onAsk={() => {}} />);
    expect(chip).toContain('title="Fix …/footer.ts"');
    expect(chip).toContain("About:</span> Fix …/footer.ts</p>");
    expect(chip).not.toContain("/Users/me/secret");
    expect(chip).toContain("What is still missing?");
    expect(chip).toContain("What do you need from me?");
    const line = takeFocusLine("x", false)!;
    expect(line).toContain("/Users/me/secret/footer.ts");
    const text = `Sampai mana?\n\n[${line}]`;
    expect(splitPointing(text).pointing).toMatchObject({ role: "task" });
    const bubble = () => renderToStaticMarkup(<SentText text={text}>{(w) => <b>{w}</b>}</SentText>);
    expect(bubble()).toContain("About: Fix …/footer.ts");
    expect(bubble()).not.toContain("/Users/me/secret");
    setCurrentLang("id");
    expect(bubble()).toContain("Tentang: Fix …/footer.ts");
  });

  test("the questions are one group that never wraps, apart from the pick's line; Escape on that line removes the pick", () => {
    pointAt();
    let removed = 0;
    flushSync(() => root.render(createElement(PointingChip, { onAsk: () => {}, onRemoved: () => void removed++ })));
    const [group] = labelled("Quick questions");
    expect(propsOf(group!)!.role).toBe("group");
    expect(String(propsOf(group!)!.className).split(" ")).not.toContain("flex-wrap");
    expect(all(group!).filter((n) => propsOf(n)?.onClick)).toHaveLength(3);
    const line = nodes().find((n) => propsOf(n)?.onKeyDown)!;
    expect(all(line)).not.toContain(group!);
    const press = (key: string) => {
      const seen: string[] = [];
      flushSync(() => (propsOf(line)!.onKeyDown as (e: unknown) => void)({ key, preventDefault: () => seen.push("prevent"), stopPropagation: () => seen.push("stop") }));
      return seen;
    };
    expect(press("Enter")).toEqual([]);
    expect(getFocusPick()).not.toBeNull();
    expect(press("Escape")).toEqual(["prevent", "stop"]);
    expect(getFocusPick()).toBeNull();
    expect(removed).toBe(1);
  });

  test("the screen-reader heading of a sent question leaves the task line out", () => {
    const items = [{ id: "u1", role: "user" as const, text: `Sampai mana?\n\n[${LINE}]`, ts: "2026-01-01T00:00:00Z" }];
    const html = renderToStaticMarkup(<ChatThread view={emptyView()} earlier={{ items: items as never, before: null, loading: false, error: null }} onLoadEarlier={() => {}} hasTranscript pending={[]} onDismissPending={() => {}} running={false} />);
    expect(html).toContain(">You: Sampai mana?</h2>");
  });
});

describe("the rows' words", () => {
  test("a name cut from the title gives way to the whole title; a given name stays", () => {
    expect(rowName(TITLE, 'Video button: "beside')).toBe(TITLE);
    expect(rowName(TITLE, undefined)).toBe(TITLE);
    expect(rowName(TITLE, "Video call")).toBe("Video call");
    const topics = [{ id: 496, name: 'Video button: "beside', hue: 1 as const, steps: [], runs: [] }];
    const html = renderToStaticMarkup(<JourneyCard journeys={[journeys[0]!]} topics={topics} hidePaths={false} />);
    expect(html).toContain("Details of Video button: &quot;beside&quot; the camera");
    expect(html).toContain("bg-(--bot-teal)");
  });

  test("why a task did not close is said in plain words, both languages", () => {
    expect(taskWhy("Not closed: no evidence")).toBe("Not closed yet: no proof of the result");
    for (const r of ["running", "no evidence", "unverified", "uncommitted", "merge not detected"]) expect(taskWhy(`Not closed: ${r}`)).toStartWith("Not closed yet: ");
    expect(taskWhy("Not closed: something new")).toBe("Not closed: something new");
    setCurrentLang("id");
    expect(taskWhy("Not closed: no evidence")).toBe("Belum ditutup: belum ada bukti hasilnya");
  });

  test("with no step under way the line says how many are finished, not the state again", () => {
    const steps = [...Array(7)].map((_, i) => ({ title: `S${i}`, state: i < 6 ? "done" as const : "next" as const }));
    const j: Journey = { ...journey(3, "Big"), steps, done: 6, total: 7, state: "paused" };
    expect(progressOf(j).text).toBe("86% · 6 of 7 done");
    setCurrentLang("id");
    expect(progressOf(j).text).toBe("86% · 6 dari 7 selesai");
  });
});
