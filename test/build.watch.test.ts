import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BuildWatch, IDLE_MS, RELOADED_KEY, RETRY_LIMIT_MS, TYPING_MS, unsavedText, type BuildEnv } from "../src/web/lib/build.watch.ts";
import { SCROLL_KEY, takeScroll } from "../src/web/lib/scroll.keep.ts";
import { uploadsBusy, whileUploading } from "../src/web/lib/uploads.busy.ts";
import { holdPlainMic, isConversationOn, isPlainMicBusy, setConversationOn } from "../src/web/lib/conversation.lock.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ReloadNotice } from "../src/web/components/whatsnew.toast.tsx";

// test-only fakes: a server whose build the test sets, a clock, and a sessionStorage map.
function fake(over: Partial<BuildEnv> = {}) {
  const box = { build: "3.28.1+a", now: 1_000_000, hidden: false, editing: false, voice: false, reloads: 0, fail: false };
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const env: BuildEnv = {
    fetchBuild: async () => { if (box.fail) throw new Error("connection refused"); return box.build; },
    hidden: () => box.hidden,
    editing: () => box.editing,
    voiceBusy: () => box.voice,
    now: () => box.now,
    wait: () => new Promise(() => {}),
    storage,
    hash: () => "#/settings/voice",
    scrollY: () => 420,
    reload: () => { box.reloads++; },
    ...over,
  };
  return { box, mem, env, watch: new BuildWatch(env) };
}

describe("BuildWatch", () => {
  test("no reload while voice is busy, even hidden or long idle; banner stays; reloads after IDLE_MS of quiet voice", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    box.voice = true;
    box.now += IDLE_MS * 4;
    await watch.check();
    expect(watch.state.banner).toBe(true);
    expect(box.reloads).toBe(0);
    box.hidden = true;
    expect(watch.trySafe()).toBe(false);
    box.hidden = false;
    box.now += IDLE_MS * 4;
    expect(watch.trySafe()).toBe(false);
    box.voice = false;
    box.now += IDLE_MS - 1;
    expect(watch.trySafe()).toBe(false);
    box.now += 1;
    expect(watch.trySafe()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("the lock getters follow conversation and plain mic state", () => {
    expect(isConversationOn() || isPlainMicBusy()).toBe(false);
    setConversationOn(true);
    expect(isConversationOn()).toBe(true);
    setConversationOn(false);
    const release = holdPlainMic();
    expect(isPlainMicBusy()).toBe(true);
    release();
    expect(isPlainMicBusy()).toBe(false);
  });

  test("the first answer is the tab's own build; the same build again does nothing", async () => {
    const { box, watch } = fake();
    await watch.check();
    await watch.check();
    expect(watch.state).toEqual({ loaded: "3.28.1+a", next: null, banner: false });
    expect(box.reloads).toBe(0);
  });

  test("a new build reloads a hidden tab at once and keeps the route and scroll", async () => {
    const { box, mem, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    box.hidden = true;
    await watch.check();
    expect(box.reloads).toBe(1);
    expect(mem.get(RELOADED_KEY)).toBe("3.28.1+b");
    expect(JSON.parse(mem.get(SCROLL_KEY)!)).toEqual({ hash: "#/settings/voice", y: 420 });
  });

  test("a running upload holds the reload, hidden or not, until it is finished", async () => {
    let done!: () => void;
    const upload = whileUploading(new Promise<void>((r) => { done = r; }));
    const { box, watch } = fake({ uploadsBusy });
    await watch.check();
    box.build = "3.28.1+b";
    box.hidden = true;
    await watch.check();
    expect(watch.trySafe()).toBe(false);
    expect(box.reloads).toBe(0);
    done();
    await upload;
    expect(watch.trySafe()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("a visible tab in use shows the banner and reloads only once idle for IDLE_MS", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    await watch.check();
    expect(watch.state.banner).toBe(true);
    expect(box.reloads).toBe(0);
    box.now += IDLE_MS - 1;
    expect(watch.trySafe()).toBe(false);
    box.now += 1;
    expect(watch.trySafe()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("typing in a text field holds the reload until no key for TYPING_MS; hiding the tab releases it", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    box.editing = true;
    watch.activity(true);
    box.now += TYPING_MS - 1;
    await watch.check();
    expect(box.reloads).toBe(0);
    box.hidden = true;
    expect(watch.safe()).toBe(true);
    box.hidden = false;
    box.now += 1;
    expect(watch.trySafe()).toBe(true);
  });

  test("a parked cursor without keys does not hold", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.editing = true;
    box.now += IDLE_MS;
    watch.activity(); // a scroll or click, no key
    box.now += IDLE_MS;
    expect(watch.safe()).toBe(true);
  });

  test("a focused field with words that are kept nowhere holds without a time limit, hidden or not", async () => {
    const { box, watch } = fake({ unsavedText: () => true });
    await watch.check();
    box.now += TYPING_MS * 10;
    expect(watch.safe()).toBe(false);
    box.hidden = true;
    expect(watch.safe()).toBe(false);
  });

  test("words are unsaved unless the field is empty, the message box, or has a saved draft", () => {
    const drafts = { length: 1, key: () => "cm.draft.thread:1", getItem: () => JSON.stringify({ text: "hello", at: Date.now() }), setItem: () => {}, removeItem: () => {} };
    const field = (over: object) => ({ tagName: "TEXTAREA", id: "", value: "", ...over }) as unknown as Element;
    expect(unsavedText(field({ value: "a new job" }), drafts)).toBe(true);
    expect(unsavedText(field({ tagName: "DIV", isContentEditable: true, textContent: "a note" }), drafts)).toBe(true);
    expect(unsavedText(field({ value: "  " }), drafts)).toBe(false);
    expect(unsavedText(field({ value: "hello" }), drafts)).toBe(false);
    expect(unsavedText(field({ id: "workspace-composer", value: "not yet written" }), drafts)).toBe(false);
    expect(unsavedText(field({ tagName: "SELECT", value: "opus" }), drafts)).toBe(false);
    expect(unsavedText(null, drafts)).toBe(false);
  });

  test("activity restarts the idle wait", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    await watch.check();
    box.now += IDLE_MS - 5;
    watch.activity();
    box.now += IDLE_MS - 5;
    expect(watch.trySafe()).toBe(false);
  });

  test("never loops: a build this tab already reloaded for only shows the banner", async () => {
    const { box, mem, watch } = fake();
    mem.set(RELOADED_KEY, "3.28.1+b");
    await watch.check();
    box.build = "3.28.1+b";
    box.hidden = true;
    await watch.check();
    expect(box.reloads).toBe(0);
    expect(watch.state.banner).toBe(true);
    watch.reloadNow(); // the owner's own Reload still works
    expect(box.reloads).toBe(1);
  });

  test("a failed read (dashboard restarting) keeps the state and does not reload", async () => {
    const { box, watch } = fake();
    box.fail = true;
    await watch.check();
    expect(watch.state.loaded).toBeNull();
    box.fail = false;
    await watch.check();
    expect(watch.state.loaded).toBe("3.28.1+a");
  });

  test("dismiss hides the banner but the reload still comes at the safe moment", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    await watch.check();
    watch.dismiss();
    expect(watch.state.banner).toBe(false);
    box.now += IDLE_MS;
    expect(watch.trySafe()).toBe(true);
  });
});

describe("BuildWatch: a page's code did not load", () => {
  /** The same tab after its reload: the same storage and server, a new watcher that has read its build. */
  async function reloaded(env: BuildEnv) {
    const watch = new BuildWatch(env);
    await watch.check();
    return watch;
  }

  const page = {};
  /** The same page failing three times in a row: what each try answered. */
  const fails = async (watch: BuildWatch, of: object = page) => [await watch.missing(of), await watch.missing(of), await watch.missing(of)];

  test("server up, same build: two more tries, then one reload, no new-version claim, and none again for that build", async () => {
    const { box, env, watch } = fake();
    await watch.check();
    box.hidden = true;
    expect(await watch.missing(page)).toBe("again");
    expect(await watch.missing(page)).toBe("again");
    expect(watch.trySafe()).toBe(false);
    expect(box.reloads).toBe(0);
    expect(await watch.missing(page)).toBe("stuck");
    expect(box.reloads).toBe(1);
    expect(watch.state).toEqual({ loaded: "3.28.1+a", next: null, banner: false });
    const after = await reloaded(env);
    expect(await fails(after)).toEqual(["again", "again", "stuck"]);
    expect(after.trySafe()).toBe(false);
    expect(box.reloads).toBe(1);
  });

  test("server down for many tries: always again, none of them counts, no reload and no banner", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.hidden = true;
    box.fail = true;
    for (let i = 0; i < 10; i++) expect(await watch.missing(page)).toBe("again");
    expect(watch.trySafe()).toBe(false);
    box.fail = false;
    expect(await watch.missing(page)).toBe("again");
    expect(watch.state.banner).toBe(false);
    expect(box.reloads).toBe(0);
  });

  test("failures are counted per page", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.hidden = true;
    for (const of of [{}, {}, {}, {}]) expect(await watch.missing(of)).toBe("again");
    expect(box.reloads).toBe(0);
  });

  test("code that arrives after all leaves no reload pending and starts a new count", async () => {
    const { box, watch } = fake();
    const other = {};
    await watch.check();
    await fails(watch);
    await fails(watch, other);
    watch.arrived(page);
    expect(await watch.missing(page)).toBe("again");
    watch.arrived(other);
    box.hidden = true;
    expect(watch.trySafe()).toBe(false);
    expect(box.reloads).toBe(0);
  });

  test("a running upload holds the reload for a stuck page", async () => {
    let uploading = true;
    const { box, watch } = fake({ uploadsBusy: () => uploading });
    await watch.check();
    box.hidden = true;
    await fails(watch);
    expect(box.reloads).toBe(0);
    uploading = false;
    expect(watch.trySafe()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("typing or a busy voice makes the reload wait", async () => {
    const { box, watch } = fake();
    await watch.check();
    box.editing = true;
    watch.activity(true);
    box.now += IDLE_MS;
    await fails(watch);
    expect(box.reloads).toBe(0);
    box.editing = false;
    box.voice = true;
    expect(watch.trySafe()).toBe(false);
    box.voice = false;
    box.now += IDLE_MS;
    expect(watch.trySafe()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("with a new build pending, one reload serves both causes and coming back does not reload again", async () => {
    const { box, env, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    await watch.check();
    expect(await watch.missing(page)).toBe("stuck");
    expect(watch.state).toEqual({ loaded: "3.28.1+a", next: "3.28.1+b", banner: true });
    box.now += IDLE_MS;
    expect(watch.trySafe()).toBe(true);
    const after = await reloaded(env);
    box.hidden = true;
    await fails(after); // the same build's page fails again: its one missing-page reload was the one above
    await after.check();
    expect(box.reloads).toBe(1);
  });

  test("a new build first seen by a missing page shows the banner and reloads once", async () => {
    const { box, mem, watch } = fake();
    await watch.check();
    box.build = "3.28.1+b";
    expect(await watch.missing(page)).toBe("stuck");
    expect(watch.state.banner).toBe(true);
    box.hidden = true;
    expect(watch.trySafe()).toBe(true);
    expect(mem.get(RELOADED_KEY)).toBe("3.28.1+b");
    expect(box.reloads).toBe(1);
  });

  test("retry reloads when the server answers, else returns false", async () => {
    const { box, watch } = fake();
    box.fail = true;
    expect(await watch.retry()).toBe(false);
    expect(box.reloads).toBe(0);
    box.fail = false;
    expect(await watch.retry()).toBe(true);
    expect(box.reloads).toBe(1);
  });

  test("retry says so after RETRY_LIMIT_MS when the read waits for the line, and its late answer never reloads", async () => {
    let answer = (_build: string) => {};
    const waits: { ms: number; end: () => void }[] = [];
    const { box, watch } = fake({
      fetchBuild: () => new Promise((resolve) => { answer = resolve; }),
      wait: (ms) => new Promise((end) => { waits.push({ ms, end }); }),
    });
    const pressed = watch.retry();
    expect(waits.map((w) => w.ms)).toEqual([RETRY_LIMIT_MS]);
    waits[0]!.end();
    expect(await Promise.race([pressed, Bun.sleep(50).then(() => "waiting")])).toBe(false);
    answer("3.28.1+a"); // the line is back, 20 s after the press
    await Bun.sleep(0);
    expect(box.reloads).toBe(0);
  });

  const blocked = (): never => { throw new Error("storage is blocked"); };
  test.each<[string, BuildEnv["storage"]]>([
    ["no storage", null],
    ["storage that throws", { getItem: blocked, setItem: blocked, removeItem: blocked }],
    ["storage that only reads", { getItem: () => null, setItem: blocked, removeItem: blocked }],
  ])("%s: no automatic reload, nothing throws, the owner's Reload still works", async (_name, storage) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { box, watch } = fake({ storage });
      box.hidden = true;
      expect(takeScroll(storage, "#/a")).toBeNull();
      await watch.check();
      for (let i = 0; i < 3; i++) await watch.missing(watch);
      box.build = "3.28.1+b";
      await watch.check();
      expect(watch.trySafe()).toBe(false);
      expect(box.reloads).toBe(0);
      watch.reloadNow();
      expect(box.reloads).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("takeScroll", () => {
  test("returns the saved position once, only for the same hash route", () => {
    const { env, mem } = fake();
    mem.set(SCROLL_KEY, JSON.stringify({ hash: "#/a", y: 300 }));
    expect(takeScroll(env.storage, "#/a")).toBe(300);
    expect(takeScroll(env.storage, "#/a")).toBeNull();
    mem.set(SCROLL_KEY, JSON.stringify({ hash: "#/a", y: 300 }));
    expect(takeScroll(env.storage, "#/b")).toBeNull();
    mem.set(SCROLL_KEY, "{broken");
    expect(takeScroll(env.storage, "#/a")).toBeNull();
  });
});

test("ReloadNotice shows the text and one Reload button", () => {
  const render = () => renderToStaticMarkup(ReloadNotice({ onReload: () => {}, onClose: () => {} }));
  const html = render();
  expect(html).toContain("A new version is ready");
  expect(html.match(/>Reload</g)?.length).toBe(1);
  setCurrentLang("id");
  try {
    expect(render()).toContain("Versi baru sudah siap");
    expect(render()).toContain(">Muat ulang<");
  } finally {
    setCurrentLang("en");
  }
});
