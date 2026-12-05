import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { liveMeta } from "../src/server/dashboard.meta.ts";
import type { AgentDetail, AgentsResponse } from "../src/server/agents.types.ts";
import type { MachineResponse } from "../src/server/machine.api.ts";
import { run } from "../src/cli.ts";
import { appendReport } from "../src/policy/sleep.store.ts";
import { fail, privateChanges } from "../src/server/policy.api.ts";
import { sleepReport } from "../src/server/policy.sleep.api.ts";
import { maskKnown, maskPaths,privatePath, setPrivacy } from "../src/server/privacy.state.ts";
import { withProjectPaths } from "../src/server/project.env.ts";
import { PrivacyChip } from "../src/web/components/privacy.control.tsx";
import { ProcessesPanel } from "../src/web/components/machine.processes.tsx";
import { useTempHome } from "./test.home.ts";
const NAME = expect.stringMatching(/^\[path [0-9a-f]{8}\]$/) as unknown as string;

// test-only fixtures: a demo HOME and synthetic rows, never real data.
const ctx = useTempHome();
const BASE = "http://127.0.0.1:5757";
let db: Database;
const get = async <T>(path: string) => (await (await handleRequest(new Request(BASE + path), db, 5757))!).json() as Promise<T>;

beforeEach(() => {
  db = openDb();
  setPrivacy(true);
});
afterEach(() => {
  setPrivacy(false);
  db.close();
});

describe("privacy mode on the server", () => {
  test("processes: no scan data, no pids, ports or paths in the body", async () => {
    const body = await get<MachineResponse>("/api/machine/processes");
    expect(body).toMatchObject({ supported: true, privacy: true, orphans: [], procs: [], claude: { count: 0, rssMb: 0 } });
    expect(body.totals).toEqual({ orphans: 0, orphanRssMb: 0, claudeRssMb: 0, managerRssMb: 0, leftoverRssMb: 0 });
  });

  test("processes: unchanged when privacy is off", async () => {
    setPrivacy(false);
    expect(((await get<MachineResponse>("/api/machine/processes")).privacy)).toBeUndefined();
  });

  test("agents: no external agents and no env-derived warnings, in the list and the detail", async () => {
    mkdirSync(join(ctx.claude, "agents"), { recursive: true });
    writeFileSync(join(ctx.claude, "agents", "outsider.md"), "---\nname: outsider\ndescription: from a plugin\n---\nbody\n");
    const body = await get<AgentsResponse>("/api/agents");
    expect(body.items.some((a) => a.kind === "external")).toBe(false);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.warnings).toEqual([]);
    const res = (await handleRequest(new Request(`${BASE}/api/agents/outsider`), db, 5757))!;
    expect(res.status).toBe(404);
    setPrivacy(false);
    expect((await get<AgentsResponse>("/api/agents")).items.some((a) => a.name === "outsider")).toBe(true);
  });

  test("agents: file paths and the not-on-disk warning carry no HOME, in the list and the detail", async () => {
    const log = console.log;
    console.log = () => {};
    try { await run(["install"]); } finally { console.log = log; }
    rmSync(join(ctx.claude, "agents", "coder.md"));
    for (const path of ["/api/agents", "/api/agents/coder"]) {
      const body = JSON.stringify(await get(path));
      expect(body).not.toContain(ctx.home);
      expect(body).toContain(JSON.stringify(join("~", ".claude", "agents", "coder.md")).slice(1, -1)); // JSON-escaped `\` on Windows
    }
    expect((await get<AgentDetail>("/api/agents/coder")).warnings[0]).toStartWith(`${join("~", ".claude", "agents", "coder.md")} is not on disk`);
    setPrivacy(false);
    expect((await get<AgentDetail>("/api/agents/coder")).warnings[0]).toStartWith(join(ctx.claude, "agents", "coder.md"));
  });

  describe("a home with spaces or non-ASCII", () => {
    // test-only homes; useTempHome sets HOME again before the next test
    for (const home of ["/Users/Jane Doe", "/Users/José Núñez", "/home/山田 太郎"]) {
      test(`${home}: texts, settings values and errors carry none of it`, async () => {
        process.env.HOME = home;
        expect(maskPaths(`read ${home}/.claude/x.md, then '${home}'`)).toBe("read ~/.claude/x.md, then '~'");
        expect(maskPaths(`${home.normalize("NFD")}/a b/c`)).toBe("~/a b/c");
        expect(maskPaths(`run ${home.replaceAll(" ", "\\ ")}/bin/x`)).toBe("run ~/bin/x");
        const group = { hooks: [{ command: `'${home}/bin/cm' hook`, args: [`${home}/é/a/b.ts`] }] };
        const [change] = privateChanges([{ op: "add", path: `${home}/.claude/settings.json`, list: "permissions.deny", value: group } as never]);
        expect(change).toMatchObject({ path: "~/.claude/settings.json", value: { hooks: [{ command: "'~/bin/cm' hook", args: ["~/é/a/b.ts"] }] } });
        expect(await fail(500, `cannot read ${home}/x.json`).json()).toEqual({ error: "cannot read ~/x.json" });
      });
    }

    test("a longer name is another dir; non-ASCII outside HOME is hidden; the real home is hidden under a demo HOME", () => {
      process.env.HOME = "/Users/Jane Doe";
      expect(maskPaths("/Users/Jane Doert/x")).not.toContain("~");
      expect(maskPaths("see /srv/données/été/a.md now")).toBe("see [path] now");
      expect(maskPaths(`see ${userInfo().homedir}/code/x now`)).toBe("see [path] now");
    });
  });

  test("the sleep report text is masked; its size is the file's", () => {
    const since = "2026-11-28T22:00:00.000Z"; // test-only
    const text = `edited ${ctx.home}/code/app/x.ts and /etc/app/conf.d/y`;
    appendReport(since, "sess-1", text);
    const read = () => sleepReport(new URL(`${BASE}/api/policy/sleep/report?since=${since}`), undefined).sessions[0]!;
    expect(read()).toMatchObject({ text: expect.stringContaining("edited ~/code/app/x.ts and [path]"), bytes: expect.any(Number) });
    expect(read().text).not.toContain(ctx.home);
    const { bytes } = read();
    setPrivacy(false);
    expect(read()).toMatchObject({ text: expect.stringContaining(text), bytes });
  });

  test("a known path with spaces is hidden whole", () => {
    expect(maskKnown("/srv/my dir/x.md is not on disk", ["/srv/my dir/x.md"])).toEqual(expect.stringMatching(/^\[path [0-9a-f]{8}\] is not on disk$/));
  });

  test("session titles with an absolute path are masked, live and in the list", async () => {
    const title = `fix ${ctx.home}/code/app/src/x.ts and /etc/hosts`;
    db.run("INSERT INTO sessions (id, title, last_ts, first_ts) VALUES ('s1', ?, ?, ?)", [title, new Date().toISOString(), new Date().toISOString()]);
    const list = await get<{ items: { title: string }[] }>("/api/sessions?archived=include");
    expect(list.items[0]!.title).toBe("fix ~/code/app/src/x.ts and [path]");
    expect(maskPaths("see https://example.com/a/b and 3/4")).toBe("see https://example.com/a/b and 3/4");
    setPrivacy(false);
    expect((await get<{ items: { title: string }[] }>("/api/sessions?archived=include")).items[0]!.title).toBe(title);
  });

  test("r151: project paths outside HOME render as [path]; one path (a manager cwd) shows as ~ or [path]", () => {
    const page = withProjectPaths({ items: [{ project: "/srv/work/app" } as never, { project: `${ctx.home}/code/app` } as never], page: 1, pageSize: 50, total: 2 });
    expect(page.items[0]).toMatchObject({ path_display: NAME, parent: NAME, name: "app" });
    expect(page.items[1]).toMatchObject({ path_display: "~/code/app", parent: "~/code" });
    expect([privatePath(`${ctx.home}/x`), privatePath("/srv/x"), privatePath("/")]).toEqual(["~/x", NAME, NAME]);
    setPrivacy(false);
    expect(privatePath("/srv/x")).toBe("/srv/x");
  });

  test("/api/meta reports privacy so the top bar can show the chip", () => {
    const state = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 1 };
    const cfg = parseConfig("{}", "x");
    expect(liveMeta(state, () => cfg)().privacy).toBe(true);
    setPrivacy(false);
    expect(liveMeta(state, () => cfg)().privacy).toBe(false);
  });

  test("config dashboardPrivacy is read, and ignored when not a boolean", () => {
    expect(parseConfig('{"dashboardPrivacy":true}', "x").dashboardPrivacy).toBe(true);
    expect(parseConfig('{"dashboardPrivacy":"yes"}', "x").dashboardPrivacy).toBeUndefined();
  });

  test("PUT /api/privacy is refused without the write token", async () => {
    const res = (await handleRequest(new Request(`${BASE}/api/privacy`, { method: "PUT", body: "{}" }), db, 5757, undefined, { readOnly: false, token: "t".repeat(64) }))!;
    expect(res.status).toBe(403);
    expect((await get<{ on: boolean }>("/api/privacy")).on).toBe(true);
  });
});

describe("a HOME override renders as ~", () => {
  test("project paths use HOME, not os.homedir()", () => {
    const cwd = `${ctx.home}/Documents/home-readme/code/demo`;
    const page = withProjectPaths({ items: [{ project: cwd } as never], page: 1, pageSize: 50, total: 1 });
    expect(page.items[0]).toMatchObject({ path_display: "~/Documents/home-readme/code/demo", parent: "~/Documents/home-readme/code" });
  });
});

describe("privacy mode in the page", () => {
  test("the chip renders only while on", () => {
    expect(renderToStaticMarkup(createElement(PrivacyChip, { on: true }))).toContain("Privacy mode");
    expect(renderToStaticMarkup(createElement(PrivacyChip, { on: false }))).toBe("");
  });

  test("the processes panel says Hidden in privacy mode and lists nothing", () => {
    const html = renderToStaticMarkup(createElement(ProcessesPanel, { procs: [], hidden: true, readOnly: false, busy: false, onStop: () => {}, onStopAll: () => {} }));
    expect(html).toContain("Hidden in privacy mode");
    expect(html).not.toContain("Leftovers");
  });
});
