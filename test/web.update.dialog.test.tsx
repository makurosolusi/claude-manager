import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { UpdateRunState } from "../src/update/update.progress.ts";
import { UpdateLine } from "../src/web/components/settings.about.tsx";
import { heldBackText, UpdateBackView } from "../src/web/components/update.back.tsx";
import { chipText, UpdatePanel, UpdateProgress } from "../src/web/components/update.card.tsx";
import { UpdateDialogBody, UpdateSheet } from "../src/web/components/update.dialog.tsx";
import type { PageUpdate, UpdateStore } from "../src/web/lib/update.client.ts";
import { justOpened, mayUpdateHere, OPEN_GUARD_MS, ownerBusy, readLater, updateDialogState, writeLater, type Later } from "../src/web/lib/update.dialog.ts";

const noop = () => {};
const view = (o: Partial<PageUpdate> = {}): PageUpdate => ({ current: "3.35.0", latest: "3.36.0", newer: true, url: "https://example.test/r", install: { ok: true }, ...o });
const run = (o: Partial<UpdateRunState> = {}): UpdateRunState => ({ phase: "downloading", step: "x", done: 0, total: null, from: "3.35.0", to: "3.36.0", pid: 1, supervised: true, ...o });
const store = (o: Partial<UpdateStore> = {}): UpdateStore => ({ run: null, watching: false, starting: false, error: null, openShells: 0, supervised: true, ...o });
const NOW = 10_000_000;
const state = (v: PageUpdate | undefined, s = store(), later: Later | null = null, busy = false, now = NOW) => updateDialogState(v, s, later, busy, now);
const body = (s: "offer" | "running" | "failed", v = view(), st = store()) =>
  renderToStaticMarkup(<UpdateDialogBody state={s} view={v} store={st} titleId="t" onUpdate={noop} onLater={noop} onKeep={noop} onContinue={noop} />);

describe("updateDialogState", () => {
  test("offers on an opening, and waits while the owner is busy", () => {
    expect(state(view())).toBe("offer");
    expect(state(view(), store(), null, true)).toBe("none");
    expect(state(undefined)).toBe("none");
  });

  test("Later holds the same version for 30 minutes and never a newer one", () => {
    const later = { version: "3.36.0", at: NOW };
    expect(state(view(), store(), later, false, NOW + 5 * 60_000)).toBe("none");
    expect(state(view(), store(), later, false, NOW + 31 * 60_000)).toBe("offer");
    expect(state(view({ latest: "3.37.0" }), store(), later, false, NOW + 60_000)).toBe("offer");
  });

  test("a Later of an older version, or one dated in the future, does not hold the offer", () => {
    expect(state(view(), store(), { version: "3.35.5", at: NOW })).toBe("offer");
    expect(state(view(), store(), { version: "3.36.0", at: NOW + 60 * 60_000 })).toBe("offer");
  });

  test("never when it cannot be installed here, is held back, or the page may not act", () => {
    expect(state(view({ install: { ok: false, why: "x" } }))).toBe("none");
    expect(state(view({ offer: false, heldBack: { version: "3.36.0", why: "failed" } }))).toBe("none");
    expect(mayUpdateHere({ local: true, tunnel: false }, true)).toBe(true);
    expect(mayUpdateHere({ local: false, tunnel: true }, true)).toBe(true);
    expect(mayUpdateHere({ local: false, tunnel: false }, true)).toBe(false);
    expect(mayUpdateHere({ local: true, tunnel: false }, false)).toBe(false);
  });

  test("a run found under way is the chip's; only one started here keeps the dialog", () => {
    expect(state(view(), store({ run: run(), watching: true }))).toBe("none");
    expect(state(view(), store({ run: run(), watching: true, own: true }), null, true)).toBe("running");
  });

  test("a run that did not work is told, unless it is an old one of another version", () => {
    expect(state(view(), store({ run: run({ phase: "rolled-back" }) }))).toBe("failed");
    expect(state(view({ offer: false }), store({ run: run({ phase: "failed" }), own: true }))).toBe("failed");
    // An automatic one that found no network changed nothing: no window about it, the version is still offered.
    expect(state(view(), store({ run: run({ phase: "failed" }) }))).toBe("offer");
    expect(state(view({ current: "3.40.0", newer: false }), store({ run: run({ phase: "rolled-back" }) }))).toBe("none");
    expect(state(view(), store({ run: run({ phase: "rolled-back" }) }), null, true)).toBe("none");
  });

  test("a refused start keeps the offer on screen", () => {
    expect(state(view(), store({ error: "an update is already running", own: true }))).toBe("offer");
  });
});

describe("ownerBusy", () => {
  const el = (o: { value?: string; field?: boolean; own?: boolean; hidden?: boolean }) => ({
    value: o.value ?? "",
    hasAttribute: () => !!o.own,
    getClientRects: () => ({ length: o.hidden ? 0 : 1 }),
    closest: (s: string) => (s.startsWith("[data-update") ? (o.own ? {} : null) : o.field ? {} : null),
  });
  const doc = (active: ReturnType<typeof el> | null, boxes: ReturnType<typeof el>[] = [], layers: ReturnType<typeof el>[] = [], begun: ReturnType<typeof el>[] = []) =>
    ({ activeElement: active, querySelectorAll: (s: string) => (s.startsWith("textarea:") ? boxes : s === "[data-half-answered]" ? begun : layers) }) as never;

  const busy = (d: never, recording = false, pressedAt: number | null = null) => ownerBusy(d, recording, pressedAt, NOW);

  test("text in a box, recording or another dialog", () => {
    expect(busy(doc(null))).toBe(false);
    expect(busy(doc(null), true)).toBe(true);
    expect(busy(doc(null, [el({ value: "hello" })]))).toBe(true);
    expect(busy(doc(null, [el({ value: "  " })]))).toBe(false);
    expect(busy(doc(null, [el({ value: "old draft", hidden: true })]))).toBe(false);
    expect(busy(doc(null, [], [el({})]))).toBe(true);
    expect(busy(doc(null, [], [el({ own: true })]))).toBe(false);
  });

  test("a visible half-given answer counts however old the last press; a form only waiting does not", () => {
    expect(busy(doc(null, [], [], [el({})]), false, NOW - 5 * 60_000)).toBe(true);
    expect(busy(doc(null, [], [], [el({ hidden: true })]), false, NOW)).toBe(false);
    expect(busy(doc(null), false, NOW - 5 * 60_000)).toBe(false);
  });

  test("a focused field counts only within 60 s of his own press", () => {
    const focused = doc(el({ field: true }));
    expect(busy(focused)).toBe(false);
    expect(busy(focused, false, NOW - 59_000)).toBe(true);
    expect(busy(focused, false, NOW - 60_000)).toBe(false);
    expect(busy(doc(el({})), false, NOW)).toBe(false);
  });

  test("a press is not an answer for the first 700 ms", () => {
    expect(OPEN_GUARD_MS).toBe(700);
    expect(justOpened(NOW, NOW + 699)).toBe(true);
    expect(justOpened(NOW, NOW + 700)).toBe(false);
  });
});

describe("a version that kept stopping", () => {
  const gone = (o: Partial<UpdateRunState> = {}) => store({ run: run({ kind: "back", crashed: true, phase: "done", from: "3.36.0", to: "3.35.0", ...o }) });
  const here = view({ offer: false });

  test("is told as an update that did not work; a going back he pressed stays silent", () => {
    expect(state(here, gone())).toBe("failed");
    expect(state(here, gone({ crashed: undefined }))).toBe("none");
    expect(state(view({ current: "3.37.0", offer: false }), gone())).toBe("none");
    const out = body("failed", here, gone());
    expect(out).toContain("The update did not work");
    expect(out).toContain("3.36.0 did not work on this computer. You are back on 3.35.0");
  });
});

describe("the dialog", () => {
  test("offer: version, notes as plain text, the safety sentence and terminals", () => {
    const notes = Array.from({ length: 8 }, (_, i) => ({ kind: "new" as const, title: `<b>title ${i}</b>`, text: "text" }));
    const out = body("offer", view({ notes }), store({ openShells: 2 }));
    expect(out).toContain("Version 3.36.0 is here");
    expect(out).toContain("You have 3.35.0");
    expect(out).toContain("&lt;b&gt;title 5");
    expect(out).not.toContain("title 6");
    expect(out).toContain("it goes back to 3.35.0 by itself");
    expect(out).toContain("2 open terminals");
    expect(out).toContain("Update now");
    expect(out).toContain("Later");
    expect(body("offer")).not.toContain("<ul");
  });

  test("a refused start shows its sentence with usable buttons", () => {
    const out = body("offer", view(), store({ error: "an update is already running" }));
    expect(out).toContain("an update is already running");
    expect(out).not.toContain('disabled=""');
  });

  test("running and failed", () => {
    expect(body("running", view(), store({ run: run(), watching: true }))).toContain("Keep working");
    const failed = body("failed", view(), store({ run: run({ phase: "rolled-back", error: "no answer" }) }));
    expect(failed).toContain("3.36.0 did not work on this computer. You are back on 3.35.0 and nothing was lost.");
    expect(failed).toContain("<summary");
    expect(failed).toContain("no answer");
    expect(failed).toContain("Continue");
    const back = body("failed", view(), store({ run: run({ phase: "rolled-back", kind: "back", to: "3.34.0" }) }));
    expect(back).toContain("Going back to 3.34.0 did not work");
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    try {
      expect(body("offer")).toContain("Perbarui sekarang");
      expect(body("offer")).toContain("Nanti");
      const notes = [{ kind: "improved" as const, title: "a", text: "x" }, { kind: "fixed" as const, title: "b", text: "y" }];
      const out = body("offer", view({ notes }));
      expect(out).toMatch(/>Lebih baik<\/span><span[^>]*>a</);
      expect(out).toMatch(/>Diperbaiki<\/span><span[^>]*>b</);
    } finally {
      setCurrentLang("en");
    }
  });

  test("a note: its kind before the title, and a long text on at most two lines", () => {
    const text = "long words ".repeat(20).slice(0, 200);
    const out = body("offer", view({ notes: [{ kind: "new", title: "Tasks board", text }] }));
    expect(out).toMatch(/<span data-slot="badge" data-variant="default"[^>]*>New<\/span><span[^>]*>Tasks board<\/span>/);
    const line = out.match(new RegExp(`<p class="([^"]*)">${text}</p>`))![1]!;
    expect(line).toContain("line-clamp-2");
    expect(line).toContain("break-words");
    expect(line).not.toContain("truncate");
    for (const none of [body("offer"), body("offer", view({ notes: [] }))]) {
      expect(none).not.toContain("<ul");
      expect(none).not.toContain('data-slot="badge"');
    }
  });

  test("while running, the title alone says the version", () => {
    const running = (o: Partial<UpdateRunState> = {}) => body("running", view(), store({ run: run(o), watching: true }));
    expect(running()).toMatch(/<h2[^>]*>Updating to 3\.36\.0<\/h2>/);
    expect(running().split("Updating to 3.36.0")).toHaveLength(2);
    expect(running()).toContain('role="progressbar"');
    expect(running({ kind: "back", to: "3.34.0" }).split("Going back to 3.34.0")).toHaveLength(2);
    const unknown = running({ to: null });
    expect(unknown).toMatch(/<h2[^>]*>Updating<\/h2>/);
    expect(unknown.split(">Updating<")).toHaveLength(2);
  });

  test("going back any time is offered, and while running the work goes on: said once, never after a failure", () => {
    const running = store({ run: run(), watching: true });
    const failed = store({ run: run({ phase: "rolled-back" }) });
    for (const [lang, any, goesOn] of [
      ["en", "You can also go back any time in Settings › General.", "Keep working: this goes on by itself."],
      ["id", "Anda juga bisa kembali kapan saja di Settings › General.", "Silakan lanjut bekerja: ini berjalan sendiri."],
    ] as const) {
      setCurrentLang(lang);
      try {
        expect(body("offer")).toContain(any);
        expect(body("running", view(), running).split(goesOn)).toHaveLength(2);
        expect(body("failed", view(), failed)).not.toContain(goesOn);
      } finally {
        setCurrentLang("en");
      }
    }
  });

  test("in every state the dialog keeps the floating robot away", () => {
    const stores = [
      ["offer", store()],
      ["running", store({ run: run(), watching: true })],
      ["failed", store({ run: run({ phase: "failed" }) })],
      ["failed", store({ run: run({ kind: "back", crashed: true, phase: "done" }) })],
    ] as const;
    for (const [s, st] of stores) {
      const out = renderToStaticMarkup(<UpdateSheet state={s} view={view()} store={st} titleId="t" openedAt={0} onEscape={noop} onUpdate={noop} onLater={noop} onKeep={noop} onContinue={noop} />);
      expect(out).toMatch(/^<dialog [^>]*data-full-picture=""/);
    }
  });
});

describe("chip, Settings and notice", () => {
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  const held = view({ offer: false, heldBack: { version: "3.36.0", why: "left" } });

  test("chip and button follow offer", () => {
    expect(chipText(held, store())).toBeNull();
    expect(renderToStaticMarkup(<UpdatePanel view={held} store={store()} onStart={noop} onDismiss={noop} />)).toBe("");
  });

  test("Settings: a held-back latest is not advertised, and installing it anyway comes last", () => {
    for (const [why, said] of [["left", "3.36.0 is skipped because you went back from it."], ["failed", "3.36.0 is skipped because it did not work on this computer."]] as const) {
      const v = view({ offer: false, heldBack: { version: "3.36.0", why }, previous: { version: "3.34.0", ready: true } });
      const out = renderToStaticMarkup(<><UpdateLine view={v} /><UpdateBackView view={v} store={store()} mayAct /></>);
      expect(renderToStaticMarkup(<UpdateLine view={v} />)).toBe("");
      expect(out).not.toContain("is available");
      expect(out.split(said)).toHaveLength(2);
      expect(out.split('href="https://example.test/r"')).toHaveLength(2);
      expect(out.indexOf(said)).toBeLessThan(out.indexOf('href="https://example.test/r"'));
      expect(out).toMatch(/>Go back to 3\.34\.0<\/button>.*<button[^>]*data-variant="ghost"[^>]*>Install 3\.36\.0 anyway<\/button><\/div>$/);
    }
  });

  test("Settings: a release newer than the held-back one is offered, with no button for the old one", () => {
    const v = view({ latest: "3.37.0", offer: true, heldBack: { version: "3.36.0", why: "left" } });
    const out = renderToStaticMarkup(<><UpdateLine view={v} /><UpdatePanel view={v} store={store()} onStart={noop} onDismiss={noop} /><UpdateBackView view={v} store={store()} mayAct /></>);
    expect(out).toContain("3.37.0 is available");
    expect(out.split('href="https://example.test/r"')).toHaveLength(2);
    expect(out.indexOf('href="https://example.test/r"')).toBeLessThan(out.indexOf("3.36.0 is skipped"));
    expect(out).toContain("Update to 3.37.0");
    expect(out).toContain("3.36.0 is skipped");
    expect(out).not.toContain("anyway");
  });

  test("Settings: the held-back sentence, Install anyway and Go back", () => {
    const v = view({ offer: false, heldBack: { version: "3.36.0", why: "failed" }, previous: { version: "3.34.0", ready: true } });
    const out = renderToStaticMarkup(<UpdateBackView view={v} store={store()} mayAct />);
    expect(out).toContain("it did not work on this computer");
    expect(out).toContain("Install 3.36.0 anyway");
    expect(out).toContain("Previous version: 3.34.0");
    expect(out).toContain(">Go back to 3.34.0</button>");
    expect(renderToStaticMarkup(<UpdateBackView view={v} store={store()} mayAct={false} />)).not.toContain("<button");
    expect(heldBackText({ version: "3.36.0", why: "left" })).toContain("3.36.0 is skipped because you went back from it");
    for (const word of [/downgrade/i, /rollback/i]) expect(out).not.toMatch(word);
  });

  test("a going back says so", () => {
    expect(renderToStaticMarkup(<UpdateProgress run={run({ kind: "back", to: "3.35.0" })} />)).toContain("Going back to 3.35.0");
  });

  test("Later is read back; blocked or broken storage shows it again", () => {
    const kept = new Map<string, string>();
    Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
    writeLater("3.36.0", 5);
    expect(readLater()).toEqual({ version: "3.36.0", at: 5 });
    kept.set("cm.update.later", "{broken");
    expect(readLater()).toBeNull();
    Object.assign(globalThis, { localStorage: { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } });
    writeLater("3.36.0", 5);
    expect(readLater()).toBeNull();
  });
});
