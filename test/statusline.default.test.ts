import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installCommand } from "../src/commands/install.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { autoStatusLine, AUTO_ON, ownStatusLine, setStatusLine, statusLineState } from "../src/statusline/statusline.service.ts";
import { statusLineView, type StatusLineView } from "../src/statusline/statusline.status.ts";
import { previewStatusLine } from "../src/statusline/statusline.render.ts";
import { StatusLineBody } from "../src/web/components/claude.statusline.tsx";
import { ENTRIES, searchSettings } from "../src/web/lib/settings.registry.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
// test-only: the owner's own line, kept as `prev` when ours goes on.
const MINE = '{"model":"opus","statusLine":{"type":"command","command":"~/mine.sh"}}';
let path: string;
const settings = () => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
const dropLine = () => { const s = settings(); delete s.statusLine; writeFileSync(path, JSON.stringify(s)); };
beforeEach(() => { path = join(ctx.claude, "settings.json"); });

describe("on by default", () => {
  test("a fresh install with no settings file puts the line on, and the dashboard shows Standard", async () => {
    const log = console.log;
    console.log = () => {};
    try {
      expect(await installCommand.run([])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(settings().statusLine).toEqual(ownStatusLine());
    expect((await loadConfig()).statusLine).toEqual({ mode: "standard" });
    expect(await statusLineView(null)).toMatchObject({ mode: "standard", state: "ours", installed: true });
  });

  test("ours missing from the file while the mode is not off (rewritten, restored or synced settings.json) comes back on and is said", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    writeFileSync(path, MINE);
    await install(resolveTarget("user"), await loadConfig());
    await autoStatusLine();
    dropLine();
    expect(settings().statusLine).toBeUndefined();
    expect(await autoStatusLine()).toBe(AUTO_ON);
    expect(settings().statusLine).toEqual(ownStatusLine());
    expect((await loadConfig()).statusLine).toEqual({ mode: "standard" });
    // The line it replaced is still recorded: `use off` puts it back.
    expect((await statusLineState()).record?.prev).toEqual({ type: "command", command: "~/mine.sh" });
    await setStatusLine("off");
    expect(settings().statusLine).toEqual({ type: "command", command: "~/mine.sh" });
  });

  test("only an explicit off stays off, even when the line is missing from the file", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    await install(resolveTarget("user"), await loadConfig());
    await autoStatusLine();
    await setStatusLine("off");
    expect(await autoStatusLine()).toBeNull();
    expect(settings().statusLine).toBeUndefined();
  });

  test("an explicit off survives install and update, whether it was recorded before or after the install and whether or not the line is in the file", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    await setStatusLine("off"); // before any install: recorded, not refused
    expect((await loadConfig()).statusLine).toEqual({ mode: "off" });
    await install(resolveTarget("user"), await loadConfig());
    expect(await autoStatusLine()).toBeNull();
    expect(settings().statusLine).toBeUndefined();
    await install(resolveTarget("user"), await loadConfig()); // update
    expect(await autoStatusLine()).toBeNull();
    expect(settings().statusLine).toBeUndefined();
    await setStatusLine("standard");
    await setStatusLine("off");
    dropLine();
    await install(resolveTarget("user"), await loadConfig());
    expect(await autoStatusLine()).toBeNull();
    expect(settings().statusLine).toBeUndefined();
    expect((await loadConfig()).statusLine).toEqual({ mode: "off" });
  });

  test("a minimal choice survives the restore", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    await install(resolveTarget("user"), await loadConfig());
    await setStatusLine("minimal");
    dropLine();
    await autoStatusLine();
    expect(settings().statusLine).toEqual(ownStatusLine());
    expect((await loadConfig()).statusLine).toEqual({ mode: "minimal" });
  });
});

describe("Settings entry", () => {
  test("Status line has its own entry in Claude Code, found by name, and the card it mounts is on by default", () => {
    const e = ENTRIES.find((x) => x.id === "statusline");
    expect(e).toMatchObject({ section: "claude-code", label: "Status line", store: "claude" });
    expect(e!.help).toContain("On by default");
    for (const q of ["status line", "statusline", "footer"]) expect(searchSettings(q).map((x) => x.id)).toContain("statusline");
    const view: StatusLineView = { mode: "standard", state: "ours", installed: true, etag: "e", notes: [], preview: { standard: previewStatusLine("standard"), minimal: previewStatusLine("minimal") } };
    const html = renderToStaticMarkup(createElement(StatusLineBody, { view, readOnly: false, busy: false, onPick: () => {} }));
    expect(html.match(/<input[^>]*checked/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*checked[^>]*>[\s\S]*?Standard/);
  });
});
