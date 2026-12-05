import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { displayPath, tildify, tildifyDeep } from "../src/claude/path.display.ts";
import { etagOf } from "../src/claude/text.file.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { SettingsView } from "../src/server/claude.types.ts";
import { draftOf, valueOf } from "../src/web/components/claude.settings.control.tsx";
import { get, makeProject, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const mod = () => makeClaudeSettingsModule({ managed: () => [] });

describe("displayPath and tildify", () => {
  test("replace HOME only at path boundaries", () => {
    process.env.HOME = "/Users/bob"; // test-only; useTempHome restores it
    expect(displayPath("/Users/bob")).toBe("~");
    expect(displayPath("/Users/bob/")).toBe("~/");
    expect(displayPath("/Users/bob/x/y.md")).toBe("~/x/y.md");
    expect(displayPath("/Users/bobby/x")).toBe("/Users/bobby/x");
    expect(tildify("/Users/bob")).toBe("~");
    expect(tildify("/Users/bob/")).toBe("~/");
    expect(tildify("node /Users/bob/a.js --cfg=/Users/bob/c")).toBe("node ~/a.js --cfg=~/c");
    expect(tildify("/Users/bobby/a /Users/bob.bak /x/Users/bob")).toBe("/Users/bobby/a /Users/bob.bak /x/Users/bob");
    expect(tildify("cd /Users/bob; ls")).toBe("cd ~; ls");
    expect(tildifyDeep({ a: ["/Users/bob/q", 1, true], b: { c: "/Users/bob" } })).toEqual({ a: ["~/q", 1, true], b: { c: "~" } });
  });

  test("a root HOME changes nothing", () => {
    process.env.HOME = "/";
    expect(tildify("/etc/x")).toBe("/etc/x");
    expect(displayPath("/etc/x")).toBe("/etc/x");
  });
});

describe("settings view tildify", () => {
  test("string values and Raw show ~; allowlisted values keep the file's text, and an edit round-trips", async () => {
    const path = join(ctx.claude, "settings.json");
    const text = JSON.stringify({ statusLine: { type: "command", command: `${ctx.home}/bin/line.sh` }, outputStyle: `${ctx.home}/s`, model: "opus", spinnerTipsEnabled: true, cleanupPeriodDays: 30 }, null, 2);
    put(path, text);
    const { db } = makeProject(ctx.home);
    const view = (await (await get(mod(), db, "/api/claude/settings")).json()) as SettingsView;
    const body = JSON.stringify({ effective: view.effective, raw: view.sources.map((s) => s.raw), warnings: view.warnings });
    expect(view.effective.find((k) => k.key === "statusLine.command")!.value).toBe("~/bin/line.sh");
    expect(JSON.stringify(view.sources.map((s) => s.raw))).not.toContain(ctx.home);
    expect(view.effective.find((k) => k.key === "outputStyle")!.value).toBe(`${ctx.home}/s`);
    expect(body.split(JSON.stringify(ctx.home).slice(1, -1)).length - 1).toBe(1); // only the allowlisted outputStyle carries HOME (JSON-escaped)

    // Each allowlisted row saved back through the dialog's draft -> value is a no-op: the file is untouched.
    // outputStyle is left out: the temp HOME is longer than its 64-char limit, so the server refuses it either way.
    let etag = etagOf(readFileSync(path, "utf8"));
    const rows = view.effective.filter((e) => e.editable && e.editable.type !== "env" && e.source === "user" && e.key !== "outputStyle");
    expect(rows.map((k) => k.key).sort()).toEqual(["cleanupPeriodDays", "model", "spinnerTipsEnabled"]);
    for (const k of rows) {
      const value = valueOf(k.editable!, draftOf(k.editable!, k.value));
      const res = await write(mod(), db, "PATCH", "/api/claude/settings", { scope: "user", key: k.key, value }, { headers: { "if-match": etag } });
      expect({ key: k.key, status: res.status }).toEqual({ key: k.key, status: 200 });
      etag = etagOf(readFileSync(path, "utf8"));
    }
    expect(readFileSync(path, "utf8")).toBe(text);
  });
});
