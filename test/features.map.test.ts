import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { profilesDir } from "../src/browser/browser.paths.ts";
import { appsText } from "../src/control/ops.text.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { FEATURE_MAP_MAX_CHARS, FEATURE_PROBE_BUDGET_MS, featureMapBlock, featureState, renderFeatureMap, resetFeatureState } from "../src/features/features.map.ts";
import { FEATURES, NOT_FEATURES, routeOf, type FeatureState } from "../src/features/features.registry.ts";
import { pageOf } from "../src/guide/guide.render.ts";
import { nodesDir } from "../src/nodes/nodes.paths.ts";
import { NAV_GROUPS, NAV_PAGES, OFF_NAV_PAGES, SETTINGS_NAV } from "../src/web/lib/shell.routes.ts";
import { AGENT_CLI, agentCli } from "../src/policy/policy.cli.command.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const WORDS_MAX = 270; // the sleep line took it from 250, the peers line and remotes forward from 260; the 2,000-char cap is the hard limit
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
// test-only fixtures: a set-up laptop and a fresh device
const LINKED: FeatureState = { role: "laptop", telegram: "linked", machines: ["noc-1", "office"], profiles: ["work"], sleep: "asleep until 07:00" };
const FRESH: FeatureState = { role: "laptop", telegram: "not linked", machines: [], profiles: [], sleep: "awake" };
/** The map with the CLI name put back to `claude-manager`: the map says the installed binary's path when it is not on PATH
 * (CI), so wording checks must not depend on the machine's PATH. */
const plain = (s: FeatureState) => renderFeatureMap(s).replaceAll(agentCli(), AGENT_CLI);

const pages = [...NAV_PAGES.map((p) => p.path), ...NAV_GROUPS.flatMap((g) => g.items.flatMap((i) => i.action?.path ?? [])), SETTINGS_NAV.path, ...OFF_NAV_PAGES.map((p) => p.path)];
const names = commands.map((c) => c.name);
const claimed = new Set(FEATURES.flatMap((f) => [...f.commands, ...f.pages]));

describe("coverage: no CLI command or sidebar page without a feature or a stated exemption", () => {
  test("every command and page is claimed by a feature or listed in NOT_FEATURES", () => {
    expect([...names, ...pages].filter((n) => !claimed.has(n) && !NOT_FEATURES[n])).toEqual([]);
  });
  test("nothing is stale: every claim and exemption names a real command or page, and none is both", () => {
    const real = new Set([...names, ...pages]);
    expect([...claimed, ...Object.keys(NOT_FEATURES)].filter((n) => !real.has(n))).toEqual([]);
    expect(Object.keys(NOT_FEATURES).filter((n) => claimed.has(n))).toEqual([]);
    expect(Object.values(NOT_FEATURES).every((why) => why.length > 10)).toBe(true);
  });
});

describe("the map", () => {
  test("stays within 270 words and 2,000 chars, on a set-up laptop and a fresh device", () => {
    for (const s of [LINKED, FRESH, { ...LINKED, role: "node" as const }]) {
      const map = plain(s);
      expect(words(map)).toBeLessThanOrEqual(WORDS_MAX);
      expect(map.length).toBeLessThanOrEqual(FEATURE_MAP_MAX_CHARS);
    }
  });
  test("a fresh device is told what to run and what the owner does; machines and Telegram show their state", () => {
    const fresh = plain(FRESH);
    expect(fresh).toContain("None registered: the owner adds one with `claude-manager nodes add <name> --ssh <addr>`");
    expect(fresh).toContain("Never ssh or git remote");
    expect(fresh).toContain("Telegram: not linked; the owner links it in Settings › Telegram");
    expect(fresh).toContain("claude-manager browser open <url> --profile <profile> --task \"<why>\"");
    expect(fresh).toContain("claude-manager machine apps");
    const linked = plain(LINKED);
    expect(linked).toContain("Registered: noc-1, office.");
    expect(linked).toContain("Telegram: linked. `claude-manager telegram send --text");
    expect(linked).toContain("Profiles: work.");
    expect(linked).toContain("claude-manager sleep on --for 8h --reason");
    expect(linked).toContain("Now: asleep until 07:00.");
    expect(fresh).toContain("Now: awake.");
  });
  test("the sleep probe reads the window from config.json: open → asleep until, past or absent → awake", () => {
    mkdirSync(appDir(), { recursive: true });
    const set = (until?: string) => writeFileSync(join(appDir(), "config.json"), JSON.stringify(until ? { policy: { sleep: { until } } } : {}));
    set(new Date(Date.now() + 3_600_000).toISOString());
    resetFeatureState();
    expect(featureState().sleep).toMatch(/^asleep until \d\d:\d\d$/);
    set(new Date(Date.now() - 3_600_000).toISOString());
    resetFeatureState();
    expect(featureState().sleep).toBe("awake");
    set();
    resetFeatureState();
    expect(featureState().sleep).toBe("awake");
  });
  test("every feature has a line and a command in the map", () => {
    const map = plain(FRESH);
    for (const f of FEATURES) expect(map).toContain(f.line(FRESH));
    expect(FEATURES.every((f) => /claude-manager |tool/.test(f.line(FRESH)))).toBe(true);
  });
});

describe("the glossary routes the owner's words", () => {
  const route = (phrase: string, machines: string[] = []) => routeOf(phrase, machines)?.id;
  test("Indonesian and English phrases reach their feature", () => {
    expect(route("buka browser ke localhost:3000")).toBe("browser");
    expect(route("pakai chrome untuk login")).toBe("browser");
    expect(route("tes kirim telegram")).toBe("telegram");
    expect(route("kirim ke telegram hasilnya")).toBe("telegram");
    expect(route("cek box-1", ["box-1"])).toBe("nodes");
    expect(route("remote")).toBe("nodes");
    expect(route("mesin lain")).toBe("nodes");
    expect(route("update ke versi terbaru")).toBe("update");
    expect(route("rilis sekarang")).toBe("update");
    expect(route("berapa biaya hari ini")).toBe("usage");
    expect(route("how many tokens did it use")).toBe("usage");
    expect(route("ingatkan saya besok")).toBe("reminders");
    expect(route("RAM penuh dan lemot")).toBe("memory");
    expect(route("aplikasi boros apa saja")).toBe("memory");
    expect(route("jalankan SEO audit")).toBe("agents");
    expect(route("tiap pagi jam 8")).toBe("jobs");
    expect(route("pindah divisi")).toBe("divisions");
    expect(route("simpan password ini")).toBe("secrets");
    expect(route("xyzzy nothing")).toBeUndefined();
  });
  test("a word inside another word does not route", () => expect(route("program")).toBeUndefined());
  test("guide falls back to the glossary: `guide \"kirim telegram\"` shows the send entry", () => {
    const page = pageOf(["kirim", "telegram"], "claude-manager", commands);
    expect(page.name).toBe("telegram");
    expect(page.examples.some((e) => e.startsWith("claude-manager telegram send --text"))).toBe(true);
    expect(() => pageOf(["xyzzy", "nothing"], "claude-manager", commands)).toThrow(/no guide/);
  });
});

describe("the probes", () => {
  const telegramDb = () => join(appDir(), "telegram", "telegram.db");
  const fresh = () => { resetFeatureState(); return featureState(); };

  test("an empty home gives static answers, fast", () => {
    const t0 = performance.now();
    const s = fresh();
    expect(performance.now() - t0).toBeLessThan(FEATURE_PROBE_BUDGET_MS);
    expect(s).toMatchObject({ role: "laptop", telegram: "not linked", machines: [], profiles: [] });
  });
  test("a paired Telegram, nodes and profiles are read from their stores", () => {
    mkdirSync(join(appDir(), "telegram"), { recursive: true });
    const tg = new Database(telegramDb());
    tg.run("CREATE TABLE tg_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    tg.run("INSERT INTO tg_state VALUES ('ownerUserId', '1')");
    tg.close();
    mkdirSync(nodesDir(), { recursive: true });
    const nodes = new Database(join(nodesDir(), "nodes.db"));
    nodes.run("CREATE TABLE nodes (name TEXT PRIMARY KEY)");
    nodes.run("INSERT INTO nodes VALUES ('office'), ('noc-1')");
    nodes.close();
    mkdirSync(join(profilesDir(), "work"), { recursive: true });
    mkdirSync(join(profilesDir(), ".clones"), { recursive: true });
    const t0 = performance.now();
    const s = fresh();
    expect(performance.now() - t0).toBeLessThan(FEATURE_PROBE_BUDGET_MS);
    expect(s).toMatchObject({ telegram: "linked", machines: ["noc-1", "office"], profiles: ["work"] });
  });
  test("a real paired install (WAL database kept open by the host) reads linked in the probe and in `guide`; switched off reads not linked", () => {
    const tg = openTelegramDb(); // the host's own opener: schema, WAL, 0600
    tg.run("INSERT INTO tg_state (key, value) VALUES ('ownerUserId', '1'), ('chatId', '1')");
    expect(fresh().telegram).toBe("linked");
    const page = pageOf(["kirim", "telegram"], "claude-manager", commands);
    expect(page.text[0]).toContain("Telegram: linked.");
    expect(page.text[0]).not.toContain("unknown");
    writeFileSync(join(appDir(), "config.json"), JSON.stringify({ telegram: { enabled: false } }));
    expect(fresh().telegram).toBe("not linked");
    tg.close();
  });
  test("`machine apps` prints a name, size, idle time and verdict per app, top 10", () => {
    const app = (i: number, over: object = {}) => ({ name: `App${i}`, memBytes: (i + 1) * 1024 ** 3 / 2, idleMin: 125, protected: null, suggest: null, ...over });
    const out = appsText({ supported: true, availableBytes: 2 * 1024 ** 3, apps: [app(0, { suggest: { why: "unused for 2h" } }), app(1, { protected: "front app" }), ...Array.from({ length: 12 }, (_, i) => app(i + 2))] });
    expect(out).toContain("Memory available: 2.0 GB");
    expect(out).toMatch(/App0\s+512 MB\s+idle 2h\s+suggested to close: unused for 2h/);
    expect(out).toMatch(/App1\s+1\.0 GB\s+idle 2h\s+protected: front app/);
    expect(out).not.toContain("App10");
    expect(out).not.toContain("{");
  });
  test("an unreadable store is unknown, never a throw, and the map still renders", () => {
    mkdirSync(join(appDir(), "telegram"), { recursive: true });
    writeFileSync(telegramDb(), "not a database");
    const s = fresh();
    expect(s.telegram).toBe("unknown");
    expect(featureMapBlock()).toContain("Telegram: unknown");
  });
});

describe("the SessionStart context", () => {
  const SID = "11111111-2222-4333-8444-555555555555";
  const cwd = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-fm-proj-")));
  const start = (extra: Record<string, unknown>, c = cwd()) =>
    (JSON.parse(handleLifecycle("session-start", { session_id: SID, transcript_path: "/p/x.jsonl", cwd: c, agent_type: "manager", source: "startup", ...extra }, {}, {})) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
  const MARK = "claude-manager's features";

  test("a manager gets the map in its context", () => expect(start({})).toContain(MARK));
  test("a non-manager session gets none", () => expect(start({ agent_type: "coder" })).not.toContain(MARK));
  test("it is in the protected tail: a context full of notes is cut before it", async () => {
    const { projectKeyOf } = await import("../src/host/pins.ts");
    const { emptyBrain } = await import("../src/brain/brain.types.ts");
    const { readBrain, writeBrain } = await import("../src/brain/brain.store.ts");
    const c = cwd();
    const brain = emptyBrain();
    const long = (c: string, from: number) => Array.from({ length: 15 }, (_, i) => ({ id: `b${from + i}`, text: `${c}${i} ${"x".repeat(240)}`, src: "owner" as const, at: new Date().toISOString() }));
    brain.sections.goal = long("g", 0);
    brain.sections.state = long("s", 100);
    brain.sections.tasks = long("t", 200);
    writeBrain(projectKeyOf(c), brain, readBrain(projectKeyOf(c)).etag);
    const out = start({}, c);
    expect(out).toContain(renderFeatureMap(featureState()));
    expect(out.length).toBeLessThanOrEqual(10_000);
  });
});
