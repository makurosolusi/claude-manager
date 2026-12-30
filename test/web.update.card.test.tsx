import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { UpdateAnswer } from "../src/server/update.api.ts";
import type { UpdateRunState } from "../src/update/update.progress.ts";
import { chipText, confirmText, percent, UpdatePanel } from "../src/web/components/update.card.tsx";
import type { UpdateStore } from "../src/web/lib/update.client.ts";

const noop = () => {};
const view = (o: Partial<UpdateAnswer> = {}): UpdateAnswer => ({ current: "3.0.0", latest: "3.1.0", newer: true, url: "https://example.test/r", install: { ok: true }, ...o });
const run = (o: Partial<UpdateRunState> = {}): UpdateRunState => ({ phase: "downloading", step: "x", done: 25, total: 100, from: "3.0.0", to: "3.1.0", pid: 1, supervised: true, ...o });
const store = (o: Partial<UpdateStore> = {}): UpdateStore => ({ run: null, watching: false, starting: false, error: null, openShells: 0, supervised: true, ...o });
const html = (v: UpdateAnswer | undefined, s: UpdateStore, showReason = false) =>
  renderToStaticMarkup(<UpdatePanel view={v} store={s} showReason={showReason} onStart={noop} onDismiss={noop} />);

describe("UpdatePanel", () => {
  test("a newer release that can be installed shows the Update button and the confirm text with the open terminals", () => {
    const out = html(view(), store({ openShells: 2 }));
    expect(out).toContain("Update to 3.1.0");
    expect(out).toContain("2 open terminals in the dashboard will close. Chats and workers keep running.");
    expect(confirmText(0)).toContain("No terminals are open in the dashboard.");
  });

  test("nothing shows when up to date, before the check answers, or in the sidebar when this copy can't update", () => {
    expect(html(view({ newer: false }), store())).toBe("");
    expect(html(undefined, store())).toBe("");
    expect(html(view({ install: { ok: false, why: "managed by the app" } }), store())).toBe("");
  });

  test("Settings says why it can't update here", () => {
    expect(html(view({ install: { ok: false, why: "This copy is managed by the macOS app" } }), store(), true)).toContain("This copy is managed by the macOS app");
  });

  test("a running update shows the bar with its percentage and the step", () => {
    expect(percent(run())).toBe(25);
    const out = html(view(), store({ watching: true, run: run() }));
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="25"');
    expect(out).toContain('data-act="tool"');
    expect(html(view(), store())).not.toContain("data-act=");
    expect(out).toContain("Downloading 0.0 of 0.0 MB");
    expect(out).not.toContain("Update to 3.1.0");
  });

  test("the status bar reads the title, with the share while the size is known, then the final note", () => {
    const text = (o: Partial<UpdateRunState>) => chipText(view(), store({ watching: true, run: run(o) }));
    expect(text({})).toBe("Updating to 3.1.0 · 25%");
    expect(text({ done: 0 })).toBe("Updating to 3.1.0 · 0%");
    expect(text({ total: null })).toBe("Updating to 3.1.0");
    expect(text({ phase: "installing" })).toBe("Updating to 3.1.0");
    expect(text({ kind: "back" })).toBe("Going back to 3.1.0 · 25%");
    expect(text({ phase: "rolled-back", error: "no answer" })).toContain("no answer");
    setCurrentLang("id");
    try {
      expect(text({})).toBe("Memperbarui ke 3.1.0 · 25%");
    } finally {
      setCurrentLang("en");
    }
  });

  test("before the size is known the bar is indeterminate", () => {
    expect(percent(run({ total: null }))).toBeNull();
    expect(html(view(), store({ watching: true, run: run({ phase: "checking", total: null }) }))).not.toContain("aria-valuenow");
  });

  test("a rolled-back run says so with its reason; a by-hand dashboard is told to restart it", () => {
    expect(html(view(), store({ watching: true, run: run({ phase: "rolled-back", error: "no answer in 60 s" }) }))).toContain("no answer in 60 s");
    expect(html(view(), store({ watching: true, run: run({ phase: "done-by-hand", supervised: false }) }))).toContain("restart it from its terminal");
  });

  test("an old final run that this page did not start stays out of sight", () => {
    expect(html(view({ newer: false }), store({ watching: false, run: run({ phase: "failed", error: "old" }) }))).toBe("");
  });

  test("the download made ahead is told in the owner's language, next to the button", () => {
    const at = (state: "downloading" | "ready" | "failed", o: { total?: number | null; error?: string; version?: string } = {}) =>
      html(view({ prepared: { version: "3.1.0", state, total: 3.1 * 1_048_576, ...o } }), store());
    const texts = () => [at("downloading"), at("ready"), at("failed", { error: "HTTP 500" })];
    const [downloading, ready, failed] = texts();
    expect(downloading).toContain("Downloading 3.1 MB");
    expect(ready).toContain("Ready: installing only restarts the app");
    expect(failed).toContain("Not downloaded ahead yet: HTTP 500. It will be tried again; Update still works.");
    for (const out of texts()) expect(out).toContain("Update to 3.1.0");
    expect(at("downloading", { total: null })).toContain("Downloading the update…");
    expect(at("ready", { version: "3.0.5" })).not.toContain("Ready");
    setCurrentLang("id");
    try {
      expect(at("downloading")).toContain("Men-download 3.1 MB");
      expect(at("ready")).toContain("Siap: pemasangan hanya memulai ulang aplikasi");
      expect(at("failed", { error: "HTTP 500" })).toContain("Belum di-download lebih dulu: HTTP 500");
    } finally {
      setCurrentLang("en");
    }
  });

  test("a refused start shows its message", () => {
    expect(html(view(), store({ error: "an update is already running" }))).toContain("an update is already running");
  });
});
