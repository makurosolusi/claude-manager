import { describe, expect, test } from "bun:test";
import { checkNote, deadLinks, type FetchLink, type LookupHost } from "../src/rethink/rethink.links.ts";
import { forHelper, HELD_MAX, heldText, HELPER_MAX, linksIn, parseNote, recordLine, spentText, template } from "../src/rethink/rethink.note.ts";
import type { Facts, Note, Round, WayState } from "../src/rethink/rethink.types.ts";

const NOW = Date.UTC(2026, 11, 29, 10);
const MIN = 60_000;
const NONE = { n: 0, worked: 0, said: 0 };
const WHY = "Every try only moved the scroll code, while the page itself was never the one being drawn.";
const ROOT = "The page is drawn by a window behind, and macOS stops drawing it there after a while.";
const LINKS = ["- 2026-11-12 https://developer.apple.com/docs/a: a hidden window stops drawing", "- 2026-10-01 https://webkit.org/b/1 : a flag keeps it going", "- 2024-02-03 https://news.example.co.uk/x: others left the window out"];
const WAYS = ["1. Use the agent's own browser | chance: 60 % | cost: 1 h | cheapest proof: open one page and scroll it", "2. Keep the window awake | chance: 30 % | cost: 2 h | cheapest proof: a flag and a clock", "3. Send the page as text | unusual | chance: 20 % | cost: 1 d | cheapest proof: one page as text"];
const TRIAL = ["Way: 1", "Works when: a hidden page scrolls to its end", "Stop when: 2 tries or 1 hour"];
const write = (o: { why?: string; root?: string; links?: string[]; ways?: string[]; trial?: string[] } = {}) => [
  "# Rethink T-1: Web page", "## What he still sees", '> 28 Dec 14:35 "masih"', "## What was tried", "- something", "## Why those tries did not cure it", o.why ?? WHY,
  "## Root cause now", o.root ?? ROOT, "## New from the internet", ...(o.links ?? LINKS), "## Ways", "? Where does this start, and can it be solved there?", ...(o.ways ?? WAYS), "## First trial", ...(o.trial ?? TRIAL)].join("\n");
const problems = (text: string): string[] => { const r = parseNote(text, NOW); return "problems" in r ? r.problems : []; };
const note = (text: string): Note => { const r = parseNote(text, NOW); if ("problems" in r) throw new Error(r.problems.join("\n")); return r.note; };
const answers = (by: Record<string, number | Error> = {}) => {
  const asked: string[] = [];
  const get: FetchLink = async (url) => { asked.push(url); const a = by[url] ?? 200; if (a instanceof Error) throw a; return new Response("x", { status: a }); };
  return { asked, get };
};
const failing = (code: string) => Object.assign(new TypeError("fetch failed"), { code });

const round = (o: Partial<Round> = {}): Round => ({ taskId: 1, onRequest: true, role: "coder", model: "opus", goal: "fix the scroll", brief: "", files: [], at: NOW - 90 * MIN, endedAt: NOW - 60 * MIN, outcome: "verified", failedAt: null, ...o, ends: o.ends ?? (o.endedAt === null ? [] : [o.endedAt ?? NOW - 60 * MIN]) });
const facts = (o: Partial<Facts> = {}): Facts => ({ request: { id: 1, title: "Web page" }, words: [], rounds: [], openedAt: 0, ...o });

describe("spentText", () => {
  const ways = (...states: WayState[]) => states.map((state, i) => ({ n: i + 1, name: `${i + 1} ${"long name ".repeat(16)}`.slice(0, 160), chance: 50, cost: "1 h", proof: "p", unusual: false, state, ...(state === "failed" ? { learned: "lesson ".repeat(72).slice(0, 500) } : {}) }));

  test("twelve long ways fit, and every command is whole", () => {
    const next = spentText({ ways: ways("failed", ...Array<WayState>(11).fill("open")) }, "next", "T-7");
    expect(next.length).toBeLessThanOrEqual(HELD_MAX);
    expect(next.match(/claude-manager rethink try --task T-7 --way \d+ {2}\([^\n]*, chance 50 %\)$/gm)).toHaveLength(3);
    const anew = spentText({ ways: ways("failed", "failed", ...Array<WayState>(10).fill("open")) }, "new", "T-7");
    expect(anew.length).toBeLessThanOrEqual(HELD_MAX);
    expect(anew).toContain("claude-manager rethink new --task T-7  (prints a note to fill in and save; then start a new coder)");
    for (const text of [next, anew]) expect(text).toEndWith('claude-manager rethink skip --task T-7 --why "…"');
  });

  test("one failed way with none left says so, without a lesson when there is none", () => {
    const [way] = ways("failed");
    const text = spentText({ ways: [{ ...way!, name: "Keep it awake", learned: undefined }] }, "new", "T-7");
    expect(text).toStartWith("Not started: the only way left of the note of T-7 did not work.\nDid not work: Keep it awake.\n");
  });
});

describe("parseNote", () => {
  test("reads every part", () => {
    expect(note(write())).toEqual({
      why: WHY, rootCause: ROOT,
      sources: [{ date: "2026-11-12", url: "https://developer.apple.com/docs/a", says: "a hidden window stops drawing" }, { date: "2026-10-01", url: "https://webkit.org/b/1", says: "a flag keeps it going" },
        { date: "2024-02-03", url: "https://news.example.co.uk/x", says: "others left the window out" }],
      ways: [{ n: 1, name: "Use the agent's own browser", chance: 60, cost: "1 h", proof: "open one page and scroll it", unusual: false }, { n: 2, name: "Keep the window awake", chance: 30, cost: "2 h", proof: "a flag and a clock", unusual: false },
        { n: 3, name: "Send the page as text", chance: 20, cost: "1 d", proof: "one page as text", unusual: true }],
      firstTrial: { way: 1, worksWhen: "a hidden page scrolls to its end", stopWhen: "2 tries or 1 hour" },
    });
  });

  test("the ways people write it: other lists, order, percent signs, blank lines, Windows line ends", () => {
    const ways = ["- **Own browser** | cost: 1 h | 60% | proof: open it", "", "* Awake | Cheapest proof: a flag | Chance: 60 % | Cost: 2 h", "- As text | ~60% | UNUSUAL | cost: 1 d | cheapest proof: a page"];
    const n = note(write({ ways, links: LINKS.map((l) => l.replace("- ", "* ")), trial: TRIAL.map((t) => `- **${t.replace(":", ":**")}`) }).replaceAll("\n", "\r\n\r\n"));
    expect(n.ways.map((w) => [w.n, w.name, w.chance, w.cost, w.proof, w.unusual])).toEqual([[1, "Own browser", 60, "1 h", "open it", false], [2, "Awake", 60, "2 h", "a flag", false], [3, "As text", 60, "1 d", "a page", true]]);
    expect(n.firstTrial).toEqual({ way: 1, worksWhen: "a hidden page scrolls to its end", stopWhen: "2 tries or 1 hour" });
  });

  test("a way with its parts on lines of their own, a markdown link, a date after the link", () => {
    const ways = WAYS.map((w) => w.split(" | ").map((p, i) => (i ? `   - ${p}` : p)).join("\n"));
    expect(note(write({ ways })).ways).toEqual(note(write()).ways);
    const flush = WAYS.map((w) => w.split(" | ").map((p, i) => (i ? `- ${p}` : p)).join("\n"));
    expect(note(write({ ways: flush })).ways).toEqual(note(write()).ways);
    expect(note(write({ links: ["1. [WebKit notes](https://webkit.org/b/1), 2026-10-01: a flag", "2. https://a.example/x_(y)", "   2026-09-01, 3 engines do it", LINKS[0]!] })).sources.slice(0, 2)).toEqual([
      { date: "2026-10-01", url: "https://webkit.org/b/1", says: "WebKit notes, : a flag" }, { date: "2026-09-01", url: "https://a.example/x_(y)", says: "3 engines do it" }]);
  });

  test("secrets are masked", () => {
    expect(JSON.stringify(note(write({ root: `${ROOT} token=ghp_abcdefghijklmnopqrstuvwxyz0123456789` })))).not.toContain("ghp_abc");
  });

  test.each<[string, Parameters<typeof write>[0], RegExp]>([
    ["short why", { why: "It broke." }, /"Why those tries.*more than 40 characters/],
    ["short root", { root: "" }, /"Root cause now" needs more than 40/],
    ["two links", { links: LINKS.slice(0, 2) }, /needs three links or more and has 2/],
    ["one link three times", { links: [LINKS[0]!, LINKS[0]!, LINKS[1]!] }, /needs three links or more and has 2/],
    ["one site", { links: [1, 2, 3].map((i) => `- 2026-11-12 https://${i}.webkit.org/${i}: x`) }, /All links are from webkit.org/],
    ["no dates", { links: LINKS.map((l) => l.replace(/\d{4}-\d\d-\d\d /, "")) }, /yyyy-mm-dd.*apple.*webkit.*example/],
    ["a day that does not exist", { links: [LINKS[0]!, LINKS[1]!, LINKS[2]!.replace("2024-02-03", "2024-02-31")] }, /yyyy-mm-dd.*news\.example/],
    ["a day ahead", { links: [LINKS[0]!, LINKS[1]!, LINKS[2]!.replace("2024-02-03", "2027-02-03")] }, /not ahead of today.*news\.example/],
    ["only old ones", { links: LINKS.map((l) => l.replace(/\d{4}-/, "2024-")) }, /last 12 months: add one from 2025-12-29/],
    ["http", { links: [...LINKS.slice(0, 2), "- 2026-01-01 http://old.example/x: y"] }, /http:\/\/old\.example\/x cannot be used.*https/],
    ["javascript", { links: [...LINKS.slice(0, 2), "- 2026-01-01 javascript:alert(1): y"] }, /javascript:alert\(1\) cannot be used/],
    ["two ways", { ways: WAYS.slice(1).map((w, i) => w.replace(/^\d/, String(i + 1))) }, /"Ways" needs three ways or more.*has 2/],
    ["none unusual", { ways: WAYS.map((w) => w.replace("unusual | ", "")) }, /marked "unusual"/],
    ["a way without chance and proof", { ways: [WAYS[0]!, "2. Awake | cost: 2 h", WAYS[2]!] }, /^Way 2 \(Awake\) needs a chance \(0 to 100 %\) and a cheapest proof\.$/],
    ["a chance over 100", { ways: [WAYS[0]!.replace("60", "160"), WAYS[1]!, WAYS[2]!] }, /Way 1 .* needs a chance/],
    ["a way that is not there", { trial: ["Way: 7", ...TRIAL.slice(1)] }, /number of a way in your list/],
    ["no works when", { trial: [TRIAL[0]!, TRIAL[2]!] }, /"Works when:" needs/],
    ["a long stop when", { trial: [TRIAL[0]!, TRIAL[1]!, `Stop when: ${"x".repeat(201)}`] }, /"Stop when:" needs .* at most 200/],
  ])("%s: one sentence of its own", (_, o, says) => {
    const p = problems(write(o));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(says);
  });

  test("an http link on this machine is only told that it cannot be used", () => {
    expect(problems(write({ links: [...LINKS, "- 2026-01-01 http://127.0.0.1/x: y"] }))).toEqual(["http://127.0.0.1/x cannot be used: give a link that starts with https://."]);
  });

  test.each(["localhost", "127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.100.1.1", "[::1]", "nas.local", "router", "2130706433"])("https://%s is inside this network", (host) => {
    expect(problems(write({ links: [...LINKS, `- 2026-01-01 https://${host}/x: y`] }))).toEqual([expect.stringMatching(/inside this network/)]);
  });

  test("empty, untouched and far too long: problems, quickly", () => {
    const t0 = performance.now();
    expect(problems("")).toHaveLength(7);
    const untouched = problems(template("T-1", facts(), NONE));
    expect(untouched).toEqual(problems(""));
    expect(problems("x ".repeat(100_000))).toEqual([expect.stringMatching(/keep it under 100000/)]);
    for (const junk of ["a", "- ", "1. |", "https://", "((", "\n", "# ", "2026-"]) problems(`## New from the internet\n${junk.repeat(45_000 / junk.length)}\n## Ways\n${junk.repeat(45_000 / junk.length)}`);
    expect(performance.now() - t0).toBeLessThan(2_000);
  });
});

describe("links", () => {
  const LINK = linksIn(write());

  test("a page that is gone or a site nobody knows is dead; refused, broken and slow ones are fine", async () => {
    const { get } = answers({ "https://a.io/1": 404, "https://a.io/2": 410, "https://a.io/3": failing("ENOTFOUND"), "https://a.io/4": 403, "https://a.io/5": 500, "https://a.io/6": failing("ECONNREFUSED"), "https://a.io/7": Object.assign(new Error("slow"), { name: "TimeoutError" }) });
    expect(await deadLinks([1, 2, 3, 4, 5, 6, 7].map((i) => `https://a.io/${i}`), get)).toEqual({ dead: ["https://a.io/1", "https://a.io/2", "https://a.io/3"], unchecked: false });
  });

  test("no network: nothing is dead, and the answer says it was not checked", async () => {
    const { get } = answers(Object.fromEntries(LINK.map((u) => [u, failing("ENOTFOUND")])));
    expect(await deadLinks(LINK, get)).toEqual({ dead: [], unchecked: true });
    expect(await checkNote(write(), NOW, get)).toMatchObject({ linksUnchecked: true });
  });

  test("addresses that are not public pages are never asked", async () => {
    const { asked, get } = answers();
    const text = write({ links: [...LINKS, "- 2026-01-01 javascript:alert(1): x", "- 2026-01-01 http://127.0.0.1/y: x", "- 2026-01-01 https://192.168.1.1/z: x"] });
    const r = await checkNote(text, NOW, get);
    expect("problems" in r && r.problems).toHaveLength(3);
    expect(asked).toEqual(LINK);
    await deadLinks(["https://localhost/x"], get);
    expect(asked).toHaveLength(3);
  });

  test("two ways, a dead link and no stop: three problems in one answer", async () => {
    const { get } = answers({ "https://webkit.org/b/1": 404 });
    const r = await checkNote(write({ ways: [WAYS[0]!, WAYS[2]!], trial: TRIAL.slice(0, 2) }), NOW, get);
    expect("problems" in r && r.problems).toEqual([expect.stringMatching(/three ways or more/), expect.stringMatching(/"Stop when:"/), "https://webkit.org/b/1 does not exist: give a page that opens."]);
  });

  test("a redirect into this network is a fault, and that address is never opened", async () => {
    const asked: string[] = [];
    const to: Record<string, string> = { "https://a.io/1": "https://b.io/2", "https://b.io/2": "https://169.254.169.254/latest", "https://a.io/3": "http://b.io/4", "https://a.io/round": "/round" };
    const get: FetchLink = async (url, init) => { asked.push(url); expect(init.redirect).toBe("manual"); return to[url] ? new Response(null, { status: 302, headers: { location: to[url] } }) : new Response("x"); };
    expect(await deadLinks(["https://a.io/1", "https://a.io/3", "https://c.io/fine"], get)).toEqual({ dead: [], unchecked: false, faults: [
      "https://a.io/1 leads elsewhere: https://169.254.169.254/latest is an address inside this network: give a page on the internet.",
      "https://a.io/3 leads elsewhere: http://b.io/4 cannot be used: give a link that starts with https://."] });
    expect(asked.sort()).toEqual(["https://a.io/1", "https://a.io/3", "https://b.io/2", "https://c.io/fine"]);
    asked.length = 0;
    expect(await deadLinks(["https://a.io/round"], get)).toEqual({ dead: [], unchecked: false });
    expect(asked).toHaveLength(6); // the page and five hops
    to[LINK[0]!] = "https://10.0.0.1/x";
    const r = await checkNote(write(), NOW, get);
    expect("problems" in r && r.problems).toEqual([expect.stringMatching(/leads elsewhere: https:\/\/10\.0\.0\.1\/x is an address inside this network/)]);
  });

  test.each(["https://example.com:5757/", "https://localhost./", "https://router.home./", "https://nas.local../"])("%s is refused before anything is opened", async (url) => {
    const { asked, get } = answers();
    expect(problems(write({ links: [...LINKS, `- 2026-01-01 ${url} y`] }))).toHaveLength(1);
    await deadLinks([url], get);
    expect(asked).toEqual([]);
  });

  test("a name that stands for an address inside this network is never opened, at the start or after a redirect", async () => {
    const asked: string[] = [];
    const get: FetchLink = async (url) => { asked.push(url); return url === "https://a.io/1" ? new Response(null, { status: 302, headers: { location: "https://localtest.me/x" } }) : new Response("x"); };
    for (const address of ["127.0.0.1", "10.0.0.5", "169.254.1.1", "::1", "::", "fd12::1", "fe80::1%en0", "::ffff:192.168.1.1", "::ffff:7f00:1"]) {
      const at: LookupHost = async (host) => [{ address: "93.184.216.34" }, ...(host === "localtest.me" ? [{ address }] : [])];
      expect((await deadLinks(["https://localtest.me/", "https://a.io/1"], get, at)).faults).toEqual([
        "https://localtest.me/ is an address inside this network: give a page on the internet.",
        "https://a.io/1 leads elsewhere: https://localtest.me/x is an address inside this network: give a page on the internet."]);
    }
    expect(new Set(asked)).toEqual(new Set(["https://a.io/1"]));
  });

  test("a public page is opened once; a name nobody knows stays unknown", async () => {
    const { asked, get } = answers();
    const at: LookupHost = async (host) => { if (host === "gone.io") throw failing("ENOTFOUND"); return [{ address: "2606:2800:220:1::1" }]; };
    expect(await deadLinks(["https://a.io:443/1"], get, at)).toEqual({ dead: [], unchecked: false });
    expect(asked).toEqual(["https://a.io:443/1"]);
    expect(await deadLinks(["https://a.io/1", "https://gone.io/"], get, at)).toEqual({ dead: ["https://gone.io/"], unchecked: false });
    expect(await deadLinks(["https://gone.io/"], get, at)).toEqual({ dead: [], unchecked: true });
  });

  test("a real server: redirects are followed", async () => {
    const seen: string[] = [];
    const server = Bun.serve({ port: 0, fetch: (req) => { const p = new URL(req.url).pathname; seen.push(p); return p === "/moved" ? Response.redirect("/gone") : new Response("", { status: p === "/gone" ? 404 : 200 }); } });
    const here: FetchLink = (url, init) => fetch(url.replace("https://site.example", `http://localhost:${server.port}`), init);
    try {
      expect(await deadLinks(["https://site.example/moved", "https://site.example/ok"], here)).toEqual({ dead: ["https://site.example/moved"], unchecked: false });
      expect(seen).toContain("/gone");
    } finally {
      await server.stop(true);
    }
  });
});

describe("template", () => {
  test("is filled in with his words and the tries", () => {
    const f = facts({ words: [{ at: NOW - 20 * MIN, text: `masih\nbelum bisa ${"x".repeat(300)}` }], rounds: [round(), round({ onRequest: false, goal: "other request" }), round({ endedAt: null, goal: "still running" })] });
    const t = template("T-1", f, NONE);
    expect(t).toContain('"masih belum bisa xxx');
    expect(Math.max(...t.split("\n").filter((l) => l.startsWith(">")).map((l) => l.length))).toBeLessThan(220);
    expect(t).toMatch(/- \d+ Dec \d\d:\d\d coder \(opus\): fix the scroll -> ended done; he said it was still wrong 40 min later/);
    expect(t).not.toContain("other request");
    expect(t).not.toContain("still running");
    expect(t).not.toContain("Which belief");
    expect(t).not.toContain("Your estimates");
  });
  test("filled in, it is accepted", () => {
    const words = [{ at: NOW, text: "## Ways 1. trap" }];
    const at = ["<what they had in common, and why the trouble came back>", "<where it really starts>"];
    let t = template("T-1", facts({ words }), { n: 8, worked: 3, said: 65 }, ["a", "b"]).replace(at[0]!, WHY).replace(at[1]!, ROOT);
    LINKS.forEach((l) => { t = t.replace("- <yyyy-mm-dd> <https link>: <what it teaches us>", l); });
    WAYS.forEach((w) => { t = t.replace(/^\d\. <name>.*$/m, w); });
    t = t.replace(/Way: <number>[^]*$/, TRIAL.join("\n"));
    expect(note(t)).toEqual(note(write()));
  });
  test("two ways failed: asks which belief they share", () => {
    expect(template("T-1", facts(), NONE, ["one"])).not.toContain("belief");
    expect(template("T-1", facts(), NONE, ["one", "two"])).toContain("Two ways failed (one; two). Which belief do they share?");
  });
  test("the record speaks from three results on", () => {
    expect(recordLine({ n: 2, worked: 2, said: 90 })).toBeNull();
    expect(recordLine({ n: 8, worked: 3, said: 65.2 })).toBe("Your estimates so far: said 65 % on average, 3 of 8 worked.");
  });
});

describe("texts", () => {
  const words = [{ at: NOW - MIN, text: "masih belum bisa" }, { at: NOW, text: "tetap tidak muncul" }];
  test("the hold says why, what still works and the two commands", () => {
    const t = heldText({ why: ["owner"], words, failed: [], newestAt: NOW }, "T-7", true);
    const skipped = heldText({ why: ["owner"], words, failed: [], newestAt: NOW }, "T-7", false);
    expect(skipped).not.toContain("rethink skip");
    expect(skipped).toContain("claude-manager rethink new --task T-7");
    for (const s of ['"masih belum bisa"', '"tetap tidak muncul"', "29 Dec", "researcher, architect, debugger or reviewer", "claude-manager rethink new --task T-7", 'claude-manager rethink skip --task T-7 --why "…"']) expect(t).toContain(s);
    expect(heldText({ why: ["repaired"], words: [], failed: [], file: { path: "src/a.ts", times: 4 }, newestAt: NOW }, "T-7", true)).toContain("src/a.ts was already repaired 4 times within 72 h");
  });
  test("with every reason and long texts it stays whole", () => {
    const long = "kata ".repeat(200);
    const t = heldText({ why: ["owner", "failed", "repaired"], words: words.map((w) => ({ ...w, text: long })), failed: [1, 2, 3].map(() => ({ at: NOW, role: "coder", goal: long })), file: { path: `${"deep/".repeat(80)}a.ts`, times: 3 }, newestAt: NOW }, "T-12345", true);
    expect(t.length).toBeLessThanOrEqual(HELD_MAX);
    expect(t).toEndWith('--why "…"');
    expect(t).toContain("3 rounds on this matter failed");
  });
  test("the helper gets the way on trial and what was tried, the oldest left out first", () => {
    const rounds = Array.from({ length: 30 }, (_, i) => round({ goal: `patch number ${i} ${"y".repeat(80)}`, failedAt: NOW }));
    const n = note(write());
    const short = forHelper(n, facts({ rounds: rounds.slice(0, 2) }));
    for (const s of ["The way on trial: Use the agent's own browser", "Works when: a hidden page", "Stop when: 2 tries", "Tried before, did not cure it:", "patch number 0", "patch number 1"]) expect(short).toContain(s);
    const long = forHelper({ ways: [{ ...n.ways[0]!, name: "n".repeat(160) }], firstTrial: { way: 1, worksWhen: "w".repeat(250), stopWhen: "s".repeat(200) } }, facts({ rounds }));
    expect(long.length).toBeLessThanOrEqual(HELPER_MAX);
    for (const s of ["n".repeat(160), "w".repeat(250), "s".repeat(200), "older)"]) expect(long).toContain(s);
    expect(long).not.toContain("patch number 0 ");
    expect(forHelper(n, facts())).not.toContain("Tried before");
  });
  test("a second way on trial is the one named, and the failed one is among the tries", () => {
    const [a, b, c] = note(write()).ways;
    const t = forHelper({ ways: [{ ...a!, state: "failed", learned: "the page stayed white" }, { ...b!, state: "trying" }, { ...c!, state: "open" }], firstTrial: { way: 1, worksWhen: "w", stopWhen: "s" } }, facts());
    expect(t).toContain("The way on trial: Keep the window awake");
    expect(t).toContain("- Use the agent's own browser: the page stayed white");
  });
});
