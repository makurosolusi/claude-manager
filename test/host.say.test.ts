import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkReason, WorkState } from "../src/board/work.state.ts";
import { CLAUDE_VERSION_TABLE } from "../src/claude/claude.versions.ts";
import { budgetHealth } from "../src/host/host.budget.ts";
import { claudeHealth } from "../src/host/health.claude.ts";
import { connectionHealth, health, orphansWarning, stateCorruptWarning, type ConnectionFacts, type HealthContext, type Warning } from "../src/host/health.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { buildNeeds, type NeedsSources } from "../src/needs/needs.build.ts";
import type { NeedItem, OwnerQuestion } from "../src/needs/needs.types.ts";
import type { FinishAsk } from "../src/tasks/tasks.finish.ts";
import { HealthStrip } from "../src/web/components/manager.session.health.tsx";
import type { HealthHandlers } from "../src/web/lib/health.action.ts";
import { NEED_SAY, sayOf, sayWarning, WARNING_SAY } from "../src/web/lib/host.say.ts";
import { crashWords, cutWords, taskWhy } from "../src/web/lib/host.words.ts";

// What the host writes, in the page's language (docs/plans/indonesian-interface.md §4): every code the host can send has words here.

const SRC = join(import.meta.dir, "..", "src");
const read = (f: string) => Bun.file(join(SRC, f)).text();
afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-12-23T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

// ---- samples: each builder of the host, in each of its variants ----

const sources = (o: Partial<NeedsSources>): NeedsSources => ({ approvals: [], requests: [], browsers: [], questions: [], parked: [], chats: [], friends: [], tools: [], jobs: [], finished: [], closed: [], partial: [], ...o });
const approval = (kind: "tool" | "plan" | "question" | "terminal"): NeedsSources["approvals"][number] => ({ id: "a", managerId: "m1", tool: "Bash", kind, input: { command: "ls" }, createdAt: iso(NOW), expiresAt: null });
const question = (text: string): OwnerQuestion => ({
  id: 1, managerId: "m1", project: "p", taskId: null, text, recommend: null, options: [], pictures: [], source: "tool", askedAt: NOW, passed: 0, state: "open", answer: null, by: null, closedAt: null, why: null, deliveryUuid: null, deliveredAt: null, delivered: false,
});
const chat = (id: string, state: WorkState, reason: WorkReason, detail?: string): NeedsSources["chats"][number] => ({ id, resumes: false, view: { state, reason, since: NOW, workers: 0, asks: 0, ...(detail ? { detail } : {}) } });
const WHYS = ["no evidence", "unverified", "merge not detected", "a step without a run", "the last report is not a finished one", "opened again", "no change for 14 days"];
const finished = (id: number, why = "unverified"): FinishAsk => ({ id, key: `finished:${id}:1`, managerId: "m1", project: "p", title: `request ${id}`, moved: 1, why });
const ENDS = ["crash", "crash: out of memory", "ok", "missing-transcript", "stopped", "interrupted: gone", "the host stopped while it was working", "the new host could not take the child over"];
const job = (timeout: boolean) => ({ id: "j", runId: "r", subject: "nightly: tidy up", timeout, managerId: null, at: 1 });

const NEEDS: NeedItem[] = [
  ...(["tool", "plan", "question", "terminal"] as const).map((k) => ({ approvals: [approval(k)] })),
  { requests: [{ id: "p", managerId: "m1", reasons: [], createdAt: iso(NOW) }] },
  { browsers: [{ id: "b", managerId: null, name: "Max's browser", agent: "Max", why: "a Cloudflare check", at: 1 }] },
  { browsers: [{ id: "b", managerId: null, name: "Your browser", agent: null, why: "log in to BRI", at: 1 }] },
  { browsers: [{ id: "b", managerId: null, name: "Max's browser", agent: "Max", why: "", at: 1, click: "Masuk" }] },
  { browsers: [{ id: "b", managerId: null, name: "Your browser", agent: null, why: "", at: 1, click: "" }] },
  { browsers: [{ id: "b", managerId: null, name: "Max's browser", agent: "Max", why: "", at: 1, asked: { origin: "http://127.0.0.1:5991", wants: ["camera", "microphone"] } }] },
  { desktop: { kind: "ask" as const, id: "q1", agent: { id: "a1", name: "Max" }, verb: "click" as const, name: "Send", app: "Mail", at: 1, managerId: null } },
  { desktop: { kind: "grant" as const, id: "g1", agent: null, verb: null, name: "screen", app: "", at: 1, managerId: null } },
  { questions: [question("Shall I push?")] },
  { parked: [{ id: 4, managerId: "m1", title: "Check it", status: "review" as const, why: null, at: 1 }] },
  ...ENDS.map((d) => ({ chats: [chat("m1", "failed", "crash", d)] })),
  { chats: [chat("m1", "failed", "turn-failed", "API error 500")] },
  { chats: [chat("m1", "paused", "budget")] }, { chats: [chat("m1", "paused", "budget"), chat("m2", "paused", "budget")] },
  { chats: [chat("m1", "paused", "connection")] }, { chats: [chat("m1", "paused", "connection"), chat("m2", "paused", "connection")] },
  { friends: [{ id: "f", name: "Budi", at: 1 }] }, { friends: [{ id: "f", name: null, at: 1 }] },
  { jobs: [job(false)] }, { jobs: [job(true)] },
  { tools: [{ id: "say-it", version: 1, sha256: "a".repeat(64), reach: { project: "none" as const, network: false, hosts: [], secrets: [] }, purpose: { en: "Says words", id: "Mengucapkan kata" }, project: "p", at: iso(NOW) }] },
  ...WHYS.map((w) => ({ finished: [finished(1, w)] })), { finished: [finished(1), finished(2), finished(3)] },
].flatMap((o: Partial<NeedsSources>) => buildNeeds(sources(o), new Map(), NOW).items);

const rec = (o: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "s1", cwd: "/p", projectKey: "-p", brainKey: "-p", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: "/t.jsonl", createdAt: "2026-11-01T00:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...o,
});
const ctx = (o: Partial<HealthContext> = {}): HealthContext => ({
  now: NOW, transcriptExists: true, vaultCopy: true, cleanupPeriodDays: 30, transcriptMtimeMs: NOW, contextPct: 10, resumeBroken: false, brainFailure: null, claudeVersion: "9.0.0", managedBlocking: [], crashMaxResumes: 3, ...o,
});
const exit = (reason: NonNullable<ManagerRecord["exit"]>["reason"], detail?: string) => ({ exit: { code: 1, signal: null, at: iso(NOW), reason, detail } });
const OLD = NOW - 28 * 86_400_000;
const install = (path: string, method: "npm" | "brew" | "native", version: string, wins: boolean) => ({ path, method, version, wins });
const claude = (o: Partial<NonNullable<HealthContext["claude"]>>) => ({ path: null, checkedAt: null, readError: null, installs: [], ...o });
const conn = { name: "A", source: "list" } as ManagerRecord["conn"];
const facts = (o: Partial<ConnectionFacts>): ConnectionFacts => ({ entry: null, stale: false, next: null, waitUntil: null, hostEnvIgnored: [], ...o });
const entry = (status: string, reason?: string) => ({ status, ...(reason ? { reason } : {}) }) as unknown as ConnectionFacts["entry"];

const WARNINGS: Warning[] = [
  ...[true, false].flatMap((vaultCopy) => [
    ...health(rec(), ctx({ transcriptExists: false, vaultCopy })), ...health(rec(), ctx({ transcriptMtimeMs: OLD, vaultCopy })), ...health(rec(exit("missing-transcript")), ctx({ vaultCopy })),
  ]),
  ...health(rec(), ctx({ resumeBroken: true, brainFailure: "budget exceeded", managedBlocking: ["hooks", "permissions"] })),
  ...["429 rate limit", "401 unauthorized"].flatMap((e) => health(rec(), ctx({ brainFailure: `brain summarizer failed: ${e}` }))),
  ...[1, 3].flatMap((his) => health(rec({ note: "n", unread: { his, said: "halo" } } as Partial<ManagerRecord>), ctx())),
  ...(["crash-loop", "crash-unsafe", "crash", "startup-failed", "host-restart", "bg-session"] as const).flatMap((r) => health(rec(exit(r)), ctx())),
  ...health(rec(exit("startup-failed", "spawn failed")), ctx()),
  ...health(rec({ ...exit("crash"), resumeAt: iso(NOW + 60_000), restarts: [iso(NOW)] }), ctx()),
  ...CLAUDE_VERSION_TABLE.flatMap((r) => claudeHealth(rec(), ctx({ claudeVersion: `${r.below.split(".").slice(0, 2).join(".")}.${Number(r.below.split(".")[2]) - 1}` }), r.platforms?.[0] ?? "darwin")),
  ...claudeHealth(rec(), ctx({ claude: claude({ readError: "/x/claude --version timed out" }) }), "darwin"),
  ...(["npm", "brew", "native"] as const).flatMap((m) => claudeHealth(rec(), ctx({ claude: claude({ installs: [install("/old/bin/claude", m, "9.0.0", true), install("/new/bin/claude", "native", "9.0.1", false)] }) }), "darwin")),
  ...["9.0.0", null].flatMap((fromVersion) => claudeHealth(rec(), ctx({ claude: claude({ installs: [install("/new/bin/claude", "native", "9.0.1", true)], newest: { path: "/new/bin/claude", from: "/old/bin/claude", fromVersion, at: iso(NOW) } }) }), "darwin")),
  ...claudeHealth(rec({ pid: 1, claudeVersion: "8.0.0" }), ctx(), "darwin"),
  ...connectionHealth(rec(), facts({ hostEnvIgnored: ["ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"] })),
  ...connectionHealth(rec({ conn: { ...conn!, source: "settings:user" } as ManagerRecord["conn"] }), facts({})),
  ...["dead", "exhausted"].flatMap((s) => connectionHealth(rec({ conn, pid: 1, mode: "terminal" }), facts({ entry: entry(s), next: "B" }))),
  ...connectionHealth(rec({ conn, ...exit("connection") }), facts({ waitUntil: iso(NOW) })),
  ...connectionHealth(rec({ conn, ...exit("connection") }), facts({})),
  ...connectionHealth(rec({ conn, ...exit("connection") }), facts({ entry: entry("exhausted", "billing") })),
  ...connectionHealth(rec({ conn, pid: 1 }), facts({ stale: true })),
  ...budgetHealth(rec(exit("budget")), true),
  stateCorruptWarning("state.json.corrupt-x"), orphansWarning(1), orphansWarning(3),
];

const inEnglish = <T extends object>(table: (lang?: "en" | "id") => object, code: string, f: object | undefined): T | undefined => {
  const e = (table("en") as Record<string, unknown>)[code];
  return (typeof e === "function" ? e(f ?? {}) : e) as T | undefined;
};
const codes = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]!);

describe("every code the host can send", () => {
  test("Needs you: each is built here, has words, and its English is the host's text to the byte", async () => {
    const sent = NEEDS.flatMap((i) => (i.say ? [i.say.code] : []));
    expect([...new Set(sent)].sort()).toEqual(Object.keys(NEED_SAY("en")).sort());
    const inSource = codes(await read("needs/needs.build.ts"), /\bsay\("([a-z-]+)"/g);
    expect(inSource.length).toBeGreaterThan(8);
    expect(inSource.filter((c) => !sent.includes(c))).toEqual([]);
    for (const i of NEEDS.filter((x) => x.say)) {
      const { title = i.title, detail = i.detail } = inEnglish<{ title?: string; detail?: string }>(NEED_SAY, i.say!.code, i.say!.facts)!;
      expect({ code: i.say!.code, title, detail }).toEqual({ code: i.say!.code, title: i.title, detail: i.detail });
    }
  });

  test("a browser's question reads in Indonesian; unknown wanted things keep the plain line", () => {
    const item = (asked: { origin: string; wants: string[] }, click?: string) =>
      buildNeeds(sources({ browsers: [{ id: "b", managerId: null, name: "Max's browser", agent: "Max", why: "a login page", at: 1, ...(click === undefined ? { asked } : { click }) }] }), new Map(), NOW).items[0]!;
    const camera = item({ origin: "http://127.0.0.1:5991", wants: ["camera", "teleport"] });
    const unnamed = item({ origin: "", wants: [] }, "");
    const unknown = item({ origin: "http://127.0.0.1:5991", wants: ["teleport"] });
    expect([unnamed.detail, unknown.detail, unknown.say?.code]).toEqual(["May I click this?", "a login page", "browser"]);
    setCurrentLang("id");
    expect(sayOf(camera)).toEqual({ title: "Browser Max menunggu Anda", detail: "127.0.0.1:5991 ingin memakai kamera" });
    expect(sayOf(unnamed).detail).toBe("Boleh saya klik ini?");
  });

  test("warnings: the same, with the name of the button", async () => {
    const sent = new Set(WARNINGS.map((w) => w.code));
    const inSource = [
      ...codes(`${await read("host/health.ts")}${await read("host/health.claude.ts")}${await read("host/host.budget.ts")}`, /(?:\badd\(|\bdismissable\(|\bcode: )"([a-z-]+)"/g),
    ];
    expect(inSource.length).toBeGreaterThan(20);
    expect(inSource.filter((c) => !sent.has(c))).toEqual([]);
    for (const w of WARNINGS) expect<object>({ code: w.code, ...inEnglish(WARNING_SAY, w.code, w.facts) }).toEqual({ code: w.code, text: w.message, action: w.primaryAction.label });
    expect(Object.keys(WARNING_SAY("en")).filter((c) => !sent.has(c))).toEqual(["friend-auto-replies", "job"]); // notices: one below, one in job.tick.test.ts
  });

  test("notices of other parts of the host: words, or on the list of those that stay English for now", async () => {
    let all = "";
    for await (const f of new Bun.Glob("{host,browser,needs}/**/*.ts").scan(SRC)) all += await read(f);
    const called = codes(all, /\bnotice(?:\?\.)?\(([^,()]+(?:\([^()]*\))?),/g);
    // Shown on the Managers page only (wave 4). Their facts are known in files of other parts of the host, which send none yet:
    // the daily guide (host.budget.ts), the voice (host.voice.ts), a browser (browser.attention.ts), the models (connection.wiring.ts).
    const english = ["OVER_GUIDE", "VOICE_NOTICE_CODE", "noticeCode(session)", "code"];
    // The quota warnings (connection.quota.watch.ts) are not among them: the host writes them in the owner's language itself.
    // The second "code" is a job's notice (host.timers.ts).
    const translated = ["code(e.id)", "centralCode(route)", "code"];
    expect(called.sort()).toEqual([...english, ...translated, '"friend-auto-replies"'].sort());
    expect(await read("host/host.wiring.ts")).toContain(JSON.stringify(inEnglish<{ text: string }>(WARNING_SAY, "friend-auto-replies", undefined)!.text));
  });

  test("in Indonesian nothing of the host's English is left, and what others wrote stays", () => {
    setCurrentLang("id");
    for (const i of NEEDS.filter((x) => x.say)) {
      const said = sayOf(i);
      expect([i.say!.code, `${said.title}|${said.detail}` === `${i.title}|${i.detail}`]).toEqual([i.say!.code, false]);
      expect(`${said.title} ${said.detail ?? ""}`).not.toMatch(/undefined|NaN|\b(?:[Tt]he|[Yy]our|waits|[Ss]topped|failed)\b/);
    }
    for (const w of WARNINGS) {
      const said = sayWarning(w);
      expect(said.text).not.toBe(w.message);
      expect(said.action).not.toBe(w.primaryAction.label);
      expect(said.text).not.toMatch(/undefined|NaN|\b(?:[Tt]he|[Yy]our|[Tt]his|[Ss]topped)\b/);
    }
    for (const w of WARNINGS.filter((x) => x.code === "claude-outdated")) expect(sayWarning(w).text).not.toContain(`${w.facts!.below}+`); // each row of the version table has its reason
    for (const w of WHYS) expect(sayOf(NEEDS.find((i) => i.kind === "finished" && i.detail === w)!).detail).not.toBe(w);
    const title = (code: string) => sayOf(NEEDS.find((i) => i.say?.code === code)!).title;
    expect(title("job-failed")).toContain("nightly: tidy up");
    expect(title("friend-asks")).toContain("Budi");
    expect(sayOf(NEEDS.find((i) => i.detail === "API error 500")!).detail).toBe("API error 500");
    expect(sayOf(NEEDS.find((i) => i.detail === "log in to BRI")!).detail).toBe("log in to BRI");
    expect(sayOf(NEEDS.find((i) => i.detail === "Claude Code closed by itself: out of memory")!).detail).toEndWith(": out of memory");
    expect(sayWarning(WARNINGS.find((w) => w.code === "message-unsent")!).text).toContain("“halo”");
  });
});

describe("the text as sent", () => {
  const item: NeedItem = { key: "job:j:r", keys: ["job:j:r"], kind: "job", at: 1, managerId: null, taskId: null, title: "Job failed: news", detail: "sent", tone: "danger", canSnooze: false };
  const warning: Warning = { code: "crash-loop", severity: "error", message: "Crashed 3 times", primaryAction: { label: "Resume", verb: "recover", args: {} } };

  test("from an older host, for a code the page does not know, and on an English page", () => {
    setCurrentLang("id");
    const sent = { title: "Job failed: news", detail: "sent" };
    expect(sayOf(item)).toEqual(sent);
    for (const code of ["made-tomorrow", "constructor"]) expect(sayOf({ ...item, say: { code, facts: { job: "news" } } })).toEqual(sent);
    expect(sayWarning(warning)).toEqual({ text: "Crashed 3 times", action: "Resume" }); // the code is older than its facts
    expect(sayWarning({ ...warning, code: "made-tomorrow", facts: {} })).toEqual({ text: "Crashed 3 times", action: "Resume" });
    expect(sayOf({ ...item, say: { code: "job-failed", facts: { job: "news" } } }).title).not.toBe(sent.title);
    setCurrentLang("en");
    expect(sayOf({ ...item, say: { code: "job-failed", facts: { job: "other" } } })).toEqual(sent);
  });

  test("the strip above a chat shows them, and keeps what it does", () => {
    setCurrentLang("id");
    const html = renderToStaticMarkup(createElement(HealthStrip, { health: [{ ...warning, facts: { times: 3 } }, { ...warning, code: "made-tomorrow", message: "New here" }], readOnly: false, busy: false, handlers: {} as HealthHandlers }));
    for (const text of ["Berhenti karena error 3 kali", ">Lanjutkan<", "New here", ">Resume<"]) expect(html).toContain(text);
    expect(html).not.toContain("Crashed");
  });

  test("a code without facts is said for an older host too", () => {
    setCurrentLang("id");
    expect(sayWarning({ ...warning, code: "crashed" }).text).not.toBe("Crashed 3 times");
  });
});

describe("facts carry no secret, no path of a file set aside, and nothing longer than the text", () => {
  test("secrets are masked in facts as in the text, and a long subject is cut", () => {
    const items = buildNeeds(sources({
      chats: [chat("m1", "failed", "crash", "crash: API_TOKEN=supersecretvalue failed")], jobs: [{ ...job(false), subject: `API_TOKEN=supersecretvalue ${"x".repeat(500)}` }],
      friends: [{ id: "f", name: "API_TOKEN=supersecretvalue", at: 1 }],
    }), new Map(), NOW).items;
    expect(items.map((i) => i.say?.code)).toEqual(["chat-stopped", "friend-asks", "job-failed"]);
    expect(JSON.stringify(items)).not.toContain("supersecretvalue");
    const last = items[2]!;
    expect(last.title).toBe(`Job failed: ${last.say!.facts.job}`);
  });
  test("a state file that could not be moved names a path in its text only", () => {
    expect(stateCorruptWarning("state.json (moving it aside failed: EACCES /Users/x)").facts).toBeUndefined();
  });
});

describe("what the host stored in English, on an Indonesian page", () => {
  test("is still recognised, and said in Indonesian", () => {
    const stored = {
      cut: ["the budget guard", 'a new message sent with "now"', "a restart of the session", "the connection failover (every Claude connection rate-limited or rejected)", "the host"].map((r) => `suspended mid-work by ${r}; no person rejected it`),
      crash: ENDS, task: ["stopped by the watchdog", "watchdog escalated", "worker failed"],
    };
    const say = () => [...stored.cut.map((m) => cutWords(m)), ...stored.crash.map((d) => crashWords(d)), ...stored.task.map(taskWhy)];
    const en = say();
    expect(en.slice(0, 5)).toEqual(["Stopped: the spending limit was reached", "Stopped to take your new message", "Stopped by a restart of the chat", "Stopped: no connection to Claude works right now", "Stopped by the app, not by you"]);
    expect(en.slice(5, 11)).toEqual([
      "Claude Code closed by itself. Your conversation is saved.", "Claude Code closed by itself: out of memory", "Claude Code closed by itself. Your conversation is saved.", "Claude Code no longer has this conversation.",
      "It was cut off in the middle of its work.", "It was cut off in the middle of its work: gone",
    ]);
    expect(en.slice(11)).toEqual([ENDS[6]!, ENDS[7]!, "The app stopped the helper, which hung or was cut off", "The helper seems to hang", "The helper ended with an error"]);
    setCurrentLang("id");
    const id = say();
    id.forEach((text, i) => { expect(text).toBeTruthy(); expect(text).not.toBe(en[i]!); expect(text).not.toMatch(/\b(?:the|stopped|it)\b/i); });
    expect(id[6]).toEndWith(": out of memory");
    expect(taskWhy("interrupted")).toBe("Aplikasi menghentikan helper sebelum selesai");
    setCurrentLang("en");
    expect(taskWhy("interrupted")).toBe("The app stopped the helper before it finished");
    for (const other of ["the owner said no", "constructor"]) expect([cutWords(other), crashWords(other), taskWhy(other)]).toEqual([null, other, other]);
  });
});
