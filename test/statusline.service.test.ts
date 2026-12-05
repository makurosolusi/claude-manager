import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { loadConfig } from "../src/config/config.store.ts";
import { localApi } from "../src/control/control.call.ts";
import { runOp } from "../src/control/control.run.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { installCommand } from "../src/commands/install.command.ts";
import { autoStatusLine, AUTO_ON, REPLACED, ownStatusLine, setStatusLine, statusLineState } from "../src/statusline/statusline.service.ts";
import { statusLineView } from "../src/statusline/statusline.status.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
// test-only: odd formatting on purpose, so only the exact bytes coming back passes.
const MINE = '{\n    "model": "opus",\n    "statusLine": {"type": "command", "command": "~/mine.sh"},\n  "language":"x"}\n';
const MY_LINE = { type: "command", command: "~/mine.sh" };
const NONE = '{\n\t"model": "opus",\n\t"language": "x"\n}\n';
let path: string;
const read = () => readFileSync(path, "utf8");
const line = () => (JSON.parse(read()) as { statusLine?: unknown }).statusLine;
const target = () => resolveTarget("user");
async function setup(text?: string) {
  mkdirSync(ctx.claude, { recursive: true });
  if (text !== undefined) writeFileSync(path, text);
  await install(target(), await loadConfig());
}
beforeEach(() => { path = join(ctx.claude, "settings.json"); });

describe("setup and update", () => {
  test("on when there is none, said once, with refreshInterval 10 and a command the shell can run", async () => {
    await setup(NONE);
    expect(await autoStatusLine()).toBe(AUTO_ON);
    expect(line()).toEqual(ownStatusLine());
    expect(line()).toMatchObject({ type: "command", refreshInterval: 10, command: expect.stringMatching(/ statusline$/) });
    const before = read();
    expect(await autoStatusLine()).toBeNull();
    await install(target(), await loadConfig());
    expect(read()).toBe(before);
  });

  test("the owner's own line gets ours on by default, kept as prev, and `use off` puts back the exact bytes", async () => {
    await setup(MINE);
    expect(await autoStatusLine()).toBe(REPLACED);
    expect(line()).toEqual(ownStatusLine());
    expect((await statusLineState()).record?.prev).toEqual(MY_LINE);
    expect(await autoStatusLine()).toBeNull();
    await setStatusLine("off");
    expect(line()).toEqual(MY_LINE);
  });

  test("a saved off leaves the owner's own line untouched", async () => {
    await setup(MINE);
    await setStatusLine("off");
    const before = read();
    expect(await autoStatusLine()).toBeNull();
    expect(read()).toBe(before);
    expect(line()).toEqual(MY_LINE);
  });

  test("off is remembered: by command, after removing ours by hand, and across uninstall and install", async () => {
    await setup(NONE);
    await autoStatusLine();
    await setStatusLine("off");
    expect(await autoStatusLine()).toBeNull();
    expect(line()).toBeUndefined();
    await uninstall(target());
    await setup();
    expect(await autoStatusLine()).toBeNull();
    expect(line()).toBeUndefined();

    await setStatusLine("standard");
    const s = JSON.parse(read());
    delete s.statusLine;
    writeFileSync(path, JSON.stringify(s));
    expect(await autoStatusLine()).toBeNull();
    expect((await loadConfig()).statusLine).toEqual({ mode: "off" });
    expect(await autoStatusLine()).toBeNull();
    expect(line()).toBeUndefined();
  });

  test("a line the owner put over ours is kept", async () => {
    await setup(NONE);
    await autoStatusLine();
    const s = JSON.parse(read());
    s.statusLine = { type: "command", command: "theirs" };
    writeFileSync(path, JSON.stringify(s));
    expect(await autoStatusLine()).toBeNull();
    expect(line()).toEqual({ type: "command", command: "theirs" });
    await setStatusLine("off");
    expect(line()).toEqual({ type: "command", command: "theirs" });
  });

  test("the install command does it and a broken settings file never fails the notice", async () => {
    const log = console.log;
    const said: string[] = [];
    console.log = (t: string) => void said.push(t);
    try {
      expect(await installCommand.run([])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(said.join("\n")).toContain(AUTO_ON);
    expect(said.join("\n").split("\n").length).toBeLessThanOrEqual(6);
    writeFileSync(path, "{broken");
    expect(await autoStatusLine()).toMatch(/^Status line not set: /);
    expect(read()).toBe("{broken");
  });
});

describe("switching", () => {
  test("over the owner's own line: off puts it back, and every Undo gives the exact bytes", async () => {
    await setup(MINE);
    const installed = read();
    await setStatusLine("standard");
    const on = read();
    expect(line()).toEqual(ownStatusLine());
    await setStatusLine("minimal");
    expect(read()).toBe(on);
    expect((await loadConfig()).statusLine).toEqual({ mode: "minimal" });
    await setStatusLine("off");
    expect(read()).toBe(installed);
    await setStatusLine("standard");
    expect(read()).toBe(on);
  });

  test("Undo of off keeps the key's place and the file's own formatting", async () => {
    await setup(NONE);
    await autoStatusLine();
    const s = JSON.parse(read());
    const text = `${JSON.stringify({ statusLine: s.statusLine, ...s, theme: "dark" }, null, "\t")}\r\n`;
    writeFileSync(path, text);
    await setStatusLine("off");
    expect(line()).toBeUndefined();
    await setStatusLine("standard");
    expect(read()).toBe(text);
  });

  test("uninstall restores the original bytes from every state", async () => {
    for (const original of [MINE, NONE]) {
      for (const modes of [["standard"], ["standard", "off"], ["minimal", "off", "standard"], []] as const) {
        await setup(original);
        for (const m of modes) await setStatusLine(m);
        await uninstall(target());
        expect(read()).toBe(original);
      }
    }
  });

  test("not installed, or a file changed meanwhile: refused, nothing written", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    writeFileSync(path, MINE);
    await expect(setStatusLine("standard")).rejects.toThrow("claude-manager install");
    expect(await autoStatusLine()).toBeNull();
    expect(read()).toBe(MINE);
    await setup();
    const { etag } = await statusLineState();
    writeFileSync(path, MINE);
    await expect(setStatusLine("standard", etag)).rejects.toThrow("changed on disk");
    expect(read()).toBe(MINE);
    expect(Object.keys(Object.values((await loadManifest()).installs)[0]!.settings.keys)).not.toContain("statusLine");
  });
});

describe("status, API and operation", () => {
  const managed = () => [join(ctx.home, "managed.json")];
  test("says when another file, disableAllHooks or an untrusted folder keeps it hidden", async () => {
    await setup(NONE);
    await autoStatusLine();
    const project = join(ctx.home, "p");
    mkdirSync(join(project, ".claude"), { recursive: true });
    const notes = async () => (await statusLineView(project, { managed })).notes;
    expect(await notes()).toEqual([]);
    writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "x" } }));
    expect(await notes()).toEqual([expect.stringContaining("The project's settings set another")]);
    writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ disableAllHooks: true }));
    writeFileSync(managed()[0]!, JSON.stringify({ allowManagedHooksOnly: true }));
    writeFileSync(join(ctx.claude, ".claude.json"), JSON.stringify({ projects: { "/other": { hasTrustDialogAccepted: true } } }));
    const all = (await notes()).join("\n");
    for (const part of ["disableAllHooks is on (local settings)", "organization allows only", "trust question"]) expect(all).toContain(part);
    writeFileSync(join(ctx.claude, ".claude.json"), JSON.stringify({ projects: { [ctx.home]: { hasTrustDialogAccepted: true } } }));
    expect((await notes()).join("\n")).not.toContain("trust question");
    expect(readFileSync(managed()[0]!, "utf8")).toBe('{"allowManagedHooksOnly":true}');
  });

  test("GET and PUT /api/statusline, the operation, a bad mode and a stale etag", async () => {
    await setup(MINE);
    mkdirSync(ctx.app, { recursive: true });
    const db: Database = openDb();
    try {
      const api = localApi(db, "cli");
      const get = await api("GET", "/api/statusline");
      expect(get.body).toMatchObject({ mode: "off", state: "yours", installed: true });
      expect(JSON.stringify(get.body)).not.toContain("mine.sh");
      const { etag } = get.body as { etag: string };
      expect((await api("PUT", "/api/statusline", { mode: "loud" }, etag)).status).toBe(400);
      expect((await api("PUT", "/api/statusline", { mode: "standard" })).status).toBe(428);
      expect((await api("PUT", "/api/statusline", { mode: "standard" }, etag)).body).toMatchObject({ mode: "standard", state: "ours" });
      expect((await api("PUT", "/api/statusline", { mode: "off" }, etag)).status).toBe(412);
      const before = read();
      const caller = { by: "cli", agent: null } as never;
      await runOp(findOp("statusline.use")!, { mode: "off" }, { db, caller, dryRun: true });
      expect(read()).toBe(before);
      expect((await runOp(findOp("statusline.use")!, { mode: "off" }, { db, caller })).result).toMatchObject({ mode: "off", state: "yours" });
      expect(line()).toEqual({ type: "command", command: "~/mine.sh" });
    } finally {
      db.close();
    }
  });
});

describe("Windows form (injected platform)", () => {
  test("a bare word Git Bash and PowerShell both run: forward slashes, the home as ~, no env guard", () => {
    const exe = join(ctx.home, ".claude-manager", "bin", "claude-manager.exe");
    expect(ownStatusLine(exe, "win32")).toEqual({ type: "command", command: "~/.claude-manager/bin/claude-manager.exe statusline", refreshInterval: 10 });
    // Outside the home a path with a space falls back to a quoted word (Git Bash).
    expect(ownStatusLine("/opt/my apps/claude-manager.exe", "win32").command).toBe("'/opt/my apps/claude-manager.exe' statusline");
  });
});
