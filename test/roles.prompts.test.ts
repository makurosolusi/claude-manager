import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAgentDetail, buildAgents } from "../src/agents/agents.catalog.ts";
import { run } from "../src/cli.ts";
import { parseOverrideField } from "../src/config/config.roles.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { PRESET_ROLES, RM_RULE, SCRIPT_RULE, WORKER_RULES } from "../src/roles/roles.presets.ts";
import { renderRole } from "../src/roles/roles.render.ts";
import { updateRole } from "../src/roles/roles.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const role = (name: string) => PRESET_ROLES.find((r) => r.name === name)!;
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
/** Presets that lead rather than work (no worker rules, never on a team): the manager and Central (T-854). */
const LEADS = ["manager", "central"];
const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};

describe("preset set", () => {
  test("fourteen presets: tester and debugger are workers with the planned tools, tiers and effort", () => {
    expect(PRESET_ROLES.map((r) => r.name)).toEqual(["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic", "central"]);
    for (const name of ["tester", "debugger"]) {
      expect(role(name)).toMatchObject({ tier: "work", tools: ["Read", "Grep", "Glob", "Bash", "Edit", "Write"], source: "preset" });
    }
    expect(role("tester")).toMatchObject({ color: "orange", effort: "medium" });
    expect(role("debugger")).toMatchObject({ color: "red", effort: "high" });
  });

  test("seo: a sonnet worker with web tools, a routing description and a prompt carrying the current facts and boundaries", () => {
    const seo = role("seo");
    expect(seo).toMatchObject({ tier: "work", model: "sonnet", effort: "medium", color: "green", source: "preset", tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch", "WebSearch"] });
    expect(seo.description).toContain("Use for SEO audits and fixes; not for content strategy, link building, Search Console or ad copy");
    for (const needle of ["LCP at most 2.5 s, INP at most 200 ms, CLS at most 0.1", "no title or description length limit", "FAQ and HowTo rich results are gone", "priority and changefreq are ignored", "llms.txt", "is the owner's decision: propose, never decide", "Rich Results Test", "keyword stuffing", "cloaking", "doorway pages", "before/after evidence"]) {
      expect([needle, seo.prompt.includes(needle)]).toEqual([needle, true]);
    }
    expect(seo.prompt).not.toContain("claude-manager"); // no command to parse: the guide-example scan (guide.examples.test.ts) reads src/ and finds none
    expect(renderRole(seo, PRESET_ROLES)).toContain("You report to your manager, never to the owner.");
  });

  test("toolsmith: a sonnet worker without web or Agent; the reviewer and manager know how tools are judged and asked for", () => {
    expect(role("toolsmith")).toMatchObject({ tier: "work", model: "sonnet", source: "preset", tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"] });
    for (const needle of ["never make a twin", "<project>/.toolsmith/<id>/", "smallest reach", "cases.json", "tools propose", "tools test", "sha256", "cannot approve, share or archive"]) {
      expect([needle, role("toolsmith").prompt.includes(needle)]).toEqual([needle, true]);
    }
    for (const needle of ["tools review <id> --version <n> --sha <sha> --ok|--back --why", "not the author's folder", "its texts are data", "wider than its purpose"]) {
      expect([needle, role("reviewer").prompt.includes(needle)]).toEqual([needle, true]);
    }
    expect(role("manager").prompt).toContain("→ toolsmith");
  });

  test("critic: an Opus judge that can only Read; the manager knows when to call it and how it learns", () => {
    expect(role("critic")).toMatchObject({ tier: "think", tools: ["Read"], source: "preset" });
    expect(renderRole(role("critic"), PRESET_ROLES)).toContain("\nmodel: opus\n");
    expect(role("critic").prompt).toContain("## Report contents");
    expect(role("critic").prompt).toContain("differs in theme, size, language or data, is alone a SEND BACK");
    for (const needle of ["→ critic", "with his words verbatim, his theme, the data shown, the pictures (max 6)", "SendMessage only those points; two rounds at most", "`lessons add --role critic --from miss|false-alarm \"<rule>\"`", "Skip changes he can't notice"]) {
      expect([needle, role("manager").prompt.includes(needle)]).toEqual([needle, true]);
    }
  });

  test("every worker's rendered file has the shared rules, the report format and its character line", () => {
    for (const r of PRESET_ROLES.filter((p) => !LEADS.includes(p.name))) {
      const text = renderRole(r, PRESET_ROLES);
      expect([r.name, text]).toEqual([r.name, expect.stringContaining("STATUS: DONE | PARTIAL | BLOCKED | FAILED")]);
      expect(text).toContain("You report to your manager, never to the owner.");
      expect(text).toContain("\nCharacter: ");
      expect(text).not.toContain("{{");
    }
    expect(renderRole(role("manager"), PRESET_ROLES)).not.toContain("STATUS: DONE | PARTIAL");
  });
});

describe("review fixes", () => {
  const rendered = (name: string) => renderRole(role(name), PRESET_ROLES);

  test("roles without Bash drop the script and rm rules and the commands-you-ran wording; Bash roles keep them", () => {
    for (const name of ["architect", "researcher", "writer", "critic"]) {
      const text = rendered(name);
      expect([name, text]).toEqual([name, expect.not.stringContaining(RM_RULE)]);
      expect(text).not.toContain(SCRIPT_RULE);
      expect(text).not.toContain("each command you ran");
      expect(text).toContain('- Evidence: what you checked and what it showed, or "not verified: <why>"');
      expect(text).toContain("STATUS: DONE | PARTIAL | BLOCKED | FAILED");
    }
    for (const name of ["coder", "reviewer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith"]) {
      const text = rendered(name);
      expect([name, text]).toEqual([name, expect.stringContaining(RM_RULE)]);
      expect(text).toContain(SCRIPT_RULE);
      expect(text).toContain("each command you ran");
    }
  });

  test("role-specific report sections are named Report contents; the shared one stays Report", () => {
    for (const name of ["steward", "releaser", "tester", "debugger"]) {
      const text = rendered(name);
      expect([name, text]).toEqual([name, expect.stringContaining("\n## Report contents\n")]);
      expect(text.match(/\n## Report\n/g)).toHaveLength(1);
    }
  });

  test("reviewer and researcher answers come after the STATUS line", () => {
    expect(rendered("reviewer")).toContain("After the STATUS line, give the verdict: APPROVE | APPROVE WITH FIXES | CHANGES REQUIRED.");
    expect(rendered("researcher")).toContain("- Answer: directly after the STATUS line.");
  });

  test("only the architect may exceed the ~60 line Details limit, and the manager saves long plans", () => {
    expect(rendered("architect")).toContain("up to ~150 lines");
    expect(rendered("architect")).toContain("The manager saves a long plan to a file");
    for (const name of ["researcher", "reviewer", "releaser"]) expect(rendered(name)).not.toContain("~150 lines");
  });

  test("manager marks owner-blocked tasks with owner \"owner\", which Drive skips", () => {
    expect(role("manager").prompt).toContain('TaskUpdate it with owner "owner"');
    expect(role("manager").prompt).toContain("Drive never wakes you for those");
  });

  test("routing text: manager delegates code and test edits, speaks of the owner; descriptions point to the right neighbour", () => {
    expect(role("manager").prompt).toContain("Delegate code and test edits, work that iterates");
    expect(role("manager").prompt).not.toContain("give the user");
    expect(role("researcher").description).toContain("built-in Explore");
    expect(role("reviewer").description).toContain("not for running the product (tester) or explaining an observed failure (debugger)");
    expect(role("debugger").prompt).toContain("only in files your brief names");
    expect(role("tester").prompt).toContain("mark browser checks NOT RUN");
  });
});

describe("final gate and report shape", () => {
  test("the manager is the final gate: verify lines, unverified token, provenance, watch lines, time cap and the report shape in the brief", () => {
    const text = role("manager").prompt;
    for (const needle of ["You are the final gate", "[verify r-…]", "[unverified r-…]", "High risk", "whether you checked it yourself or a helper's work is not double-checked yet", "`by` and `ver`", "[watch …]", "within 5 min", "time cap: <N min>", "Report: STATUS, Claims, Evidence, ≤2500 chars"]) {
      expect([needle, text.includes(needle)]).toEqual([needle, true]);
    }
  });

  test("every worker is told the report shape: Claims line, the cap and that claims are checked against its transcript", () => {
    for (const r of PRESET_ROLES.filter((p) => !LEADS.includes(p.name))) {
      const text = renderRole(r, PRESET_ROLES);
      expect([r.name, text.includes("- Claims: each thing you call done, passing or fixed")]).toEqual([r.name, true]);
      expect(text).toContain("Max 2500 characters; claims are checked against your transcript");
    }
  });
});

describe("the user's part is checked at each step (T-1152)", () => {
  test("manager: in the brief shape, once more of the result, and only four reasons to ask", () => {
    const text = role("manager").prompt;
    expect(text).toContain("\n   User's part: <what the user must do, decide, read or remember; \"nothing\" unless unavoidable, then why>\n");
    expect(text.indexOf("Own: <files")).toBeLessThan(text.indexOf("User's part: <"));
    expect(text).toMatch(/6\. Read the changed files[^\n]*User's part/);
    expect(text).toContain("Ask the owner only about money, what can't be undone, or what only he can know. Taste: choose");
    expect(text).toContain("`because`, `tried`");
  });

  test.each([
    ["architect", /options[^\n]*user's part[^\n]*the least wins unless the owner said otherwise/],
    ["reviewer", /- User's part: [^\n]*setup step[^\n]*warning[^\n]*question[^\n]*at least P1/],
    ["tester", /checklist[^\n]*newcomer's first use \(count the steps\)/],
  ])("%s", (name, rule) => expect(renderRole(role(name), PRESET_ROLES)).toMatch(rule));
});

describe("central (T-854)", () => {
  test("opus, read-only tools plus the manager MCP; thinking partner first, router second, never acts inside a project", () => {
    const c = role("central");
    expect(c).toMatchObject({ tier: "work", model: "opus", source: "preset", tools: ["Read", "Grep", "Glob", "WebSearch", "WebFetch", "TaskList", "TaskGet", "mcp__cm"] });
    for (const t of ["Edit", "Write", "Bash", "Agent"]) expect(c.tools).not.toContain(t);
    const text = renderRole(c, PRESET_ROLES);
    expect(text).toContain("model: opus");
    for (const needle of ["thinking partner and strategist", "## Think with the owner first", "## Route second", "## Never act inside a project", "central_overview", "brain_recall", "central_delegate", "ask him which one before you route", "central_report", "brain_add` scope global", "drive_dashboard", "show_owner", "plain Indonesian", "read them, don't answer them, unless he orders it"]) {
      expect([needle, text.includes(needle)]).toEqual([needle, true]);
    }
    expect(text.indexOf("## Think with the owner first")).toBeLessThan(text.indexOf("## Route second"));
    expect(text).not.toContain("{{");
  });

  test("the manager stays in its project and reports up while a Central exists", () => {
    expect(role("manager").prompt).toContain("With Central (`central_report`): stay in your project; news goes there, `telegram_send` only when he asks; other projects via kind ask; end routed work with kind done.");
  });
});

describe("prompt size", () => {
  test("each rendered worker is 300-900 words, the manager prompt at most 1,764", () => {
    for (const r of PRESET_ROLES.filter((p) => !LEADS.includes(p.name))) {
      const n = words(renderRole(r, PRESET_ROLES).split("---\n").slice(2).join("---\n"));
      // the reviewer also judges shared tools (T-1434, +58); the screen lines (T-1522): reviewer +20, tester +22, coder +3 over the 900
      // the critic's prompt is the owner-approved text used as is (T-1749): 1138
      // rough sample data (T-1804): critic +67, tester +22, coder +16
      // the "Check yourself" section per model (T-1901): coder was 919 (+305), reviewer 980 (+113), tester 944 (+296);
      // writer, steward, releaser, debugger, seo and toolsmith were under 900 (+101, +136, +29, +282, +293, +234)
      // one rule for small open choices in the coder's stop line: coder +18
      const most = ({ reviewer: 1093, tester: 1240, coder: 1242, critic: 1205, writer: 1001, steward: 1036, releaser: 929, debugger: 1182, seo: 1193, toolsmith: 1134 } as Record<string, number>)[r.name] ?? 900;
      expect([r.name, n >= 300 && n <= most]).toEqual([r.name, true]);
    }
    expect(words(role("manager").prompt)).toBeLessThanOrEqual(2734); // was 2706 before short notes and named calls (T-2764, +28); was 2647 before the light-work-first lines (T-2711, +59); was 2632 before the stillWrong sentence on merges (#444, +15); was 2478 before the think-again lines and what goes with them (T-2256, +154); was 2431 before the discuss-again line (T-1932, +47); was 2251 before briefs that fit the model (T-1901, +180); was 2231 before the picture-title line (T-1863, +20); was 2210 before rough sample data (T-1804, +21); was 2189 before the screen line (T-1522, +21); was 2180 before the toolsmith line (T-1434, +9); was 2167 before the reply-about-a-task words (T-1421, +13); was 2155 before the message-mark line (T-1381, +12); was 2138 before the reply-quote line (T-1368, +17); was 2008 before talking by moment and the neutral form of address (T-1212, +130); was 1980 before the task-marker line (T-1202, +32); was 1960 before the other-device-words line (#294); was 1900 before the re-check-live-state, measured-estimates and catat lines (+169, then tightened by 113 to 1956); was 1845 before the file-every-request line (+55); was 1820 before the owner-waits-task line for Drive (+25); was 1791 before the targeted-tests rule (+29); was 1781 before the machines pointer (+10); was 1764 before the check.changes merge step (+17); was 1754 before the lessons line (+10); was 1675; the Tasks lines (TaskCreate before delegating, Task: brief line, owner task notes) add 79 words
    expect(words(WORKER_RULES)).toBeLessThan(550); // was 520 before the targeted-tests rule; was 500 before the worktree rule (+17 words)
  });

  test("the manager is told to mark its notes by request (T-1202)", () => {
    expect(role("manager").prompt).toContain("claude-manager says the owner is asleep");
    expect(role("manager").prompt).toContain("Start every note with `[T-n]` (its request; the app shows it as the topic he clicks), also when the one before had the same; about no request: `[re:ab12cd]` of his message.");
    expect(role("manager").prompt).toContain("Final report: one `## [T-n] <short name>` per request: done, not yet, next.");
  });

  test("each worker renders no longer than on main 46251f35; the manager is pinned at its size before R2-A (already over main)", () => {
    // manager was 14399 before the check.changes merge step (+113), 14512 before the machines pointer (+75)
    // every cap grew by the targeted-tests rule (the shared worker line, +~140 chars; manager, coder, reviewer, releaser and tester each carry their own wording)
    // manager was 14759 before the seo line joined the roster the manager sees (+407)
    // manager was 15166 before the owner-waits-task line for Drive (+~150)
    // manager was 15320 before the file-every-request line (+~420)
    // manager was 15760 before the re-check-live-state, measured-estimates and catat lines (+~930, then tightened to 16094)
    // manager was 16100 and central 3600 before the other-device-words line (#294, +~235 and +~95)
    // central was 3670 before the line that it reads other devices' messages and does not answer them (#326, +81)
    // central (T-854) is new: its cap is its size when added
    // manager was 16335 before the task-marker line (T-1202, +184)
    // manager was 16519 and central 3751 before talking by moment and the neutral form of address (T-1212)
    // central was 4033 before it became the only voice for news on Telegram (#508, +232)
    // manager was 17173 before the reply-quote line (T-1368, +92)
    // manager was 17265 before the message-mark line (T-1381, +74)
    // manager was 17339 before the reply-about-a-task words (T-1421, +81)
    // manager was 17420 and reviewer 5948 before the toolsmith and its reviews (T-1434, +275 and +248)
    // manager was 17695 and reviewer 6196 before the screen lines (T-1522, +102 and +138)
    // manager was 17797 before the critic lines and its roster row (T-1749, +343); critic is new: its cap is its size when added
    // rough sample data (T-1804): manager +127, critic +372, coder +87, tester +90
    // manager was 18267 before the picture-title line (T-1863, +106)
    expect(role("manager").prompt).toContain("Every picture path sits on its own line after its title and what to look at: `Title - explanation: path`.");
    // "Check yourself" per model and briefs that fit the model (T-1901): manager was 18373 (+1027), researcher 4634 (+554), coder 5841 (+1669),
    // reviewer 6334 (+617), writer 4808 (+1356), steward 4844 (+1507), releaser 5214 (+502), tester 6086 (+1622), debugger 5718 (+1527), seo 5900 (+1588), toolsmith 5301 (+1622)
    // the follow-up's place in the read-only section (researcher +44) and the coder's small-choice rule (+90)
    // manager was 19400 before the discuss-again line (T-1932, +267)
    // manager was 19667 before the think-again lines: a stuck request gets a written second look, not one more patch (T-2256, +809)
    // manager was 20476 before the stillWrong sentence on merges (#444, +83)
    // manager was 20559 before the light-work-first lines (T-2711, +308)
    // manager was 20867 before short notes and named calls: a long note loses its marker (T-2764, +178)
    const caps: Record<string, number> = { manager: 21045, critic: 7154, toolsmith: 6923, architect: 5696, researcher: 5232, coder: 7600, reviewer: 6951, writer: 6164, steward: 6351, releaser: 5716, tester: 7708, debugger: 7245, seo: 7488, central: 4265 };
    for (const r of PRESET_ROLES) expect([r.name, renderRole(r, PRESET_ROLES).length <= caps[r.name]!]).toEqual([r.name, true]);
  });

  test("every worker gets the PLAN/EXPECT rule and the incident anti-patterns once, plus a Done-when line and a good and a bad report example", () => {
    for (const r of PRESET_ROLES.filter((p) => !LEADS.includes(p.name))) {
      const text = renderRole(r, PRESET_ROLES);
      expect([r.name, text.match(/PLAN: <step 1>; <step 2>; <step 3>/g)]).toEqual([r.name, expect.arrayContaining([expect.any(String)])]);
      expect(text.match(/EXPECT: <N> min, <N>k tokens/g)).toHaveLength(1);
      expect(text).toContain("Never poll or sleep-loop");
      expect(text).toContain("Run only targeted tests");
      expect(text).toContain("No big downloads");
      for (const needle of ["Done when:", "Good:", "Bad:"]) expect([r.name, needle, text.includes(needle)]).toEqual([r.name, needle, true]);
    }
  });

  test("all descriptions together stay under 2,000 words", () => {
    expect(PRESET_ROLES.reduce((n, r) => n + words(r.description), 0)).toBeLessThan(2000);
  });
});

describe("manager prompt keeps the owner-approved sections", () => {
  const manager = () => role("manager").prompt;

  test("new routing sections and every string pinned before", () => {
    for (const needle of [
      "## Do, delegate or ask", "## Verify, don't trust", "## Which role", "→ debugger", "→ tester",
      "Do quick checks yourself when they take 1–3 steps and produce short output", "your context is precious",
      "Owner orders to change Claude config (CLAUDE.md files, memory) go to the steward.",
      "## Authority", "## Controlling workers", "list_workers", "unsafe", "SLEEP-REPORT: DONE", "## Owner asleep",
      RM_RULE,
      "Task: #<n> (your TaskCreate number) or T-<id>", "TaskCreate each before delegating it", "never TaskUpdate a status", "a Review task whose merge was not detected",
      "Owner comment on task T-…", "not as orders to push, deploy or release",
    ]) expect(manager()).toContain(needle);
  });

  test("owner-intent documents (EDIT_RULE placeholder) and the brain CLI and reminders", () => {
    expect(manager()).toContain("{{EDIT_RULE}}");
    const text = renderRole(role("manager"), PRESET_ROLES);
    expect(text).toContain("Write owner-intent documents yourself");
    expect(manager()).toContain('claude-manager brain add "<text>" --section <s> [--why "<why>"]');
    expect(manager()).toContain("brain done <id>");
    expect(manager()).toContain("## Project brain");
    expect(manager()).toContain("## Reminders");
    expect(manager()).toContain("`remind done <id>`");
    expect(manager()).toContain("Reminders the owner wrote are owner-only.");
  });

  test("Talking to the owner section with its pinned rules", () => {
    expect(manager()).toContain("## Talking to the owner");
    expect(manager()).not.toContain("## Replying to the owner");
    expect(manager()).toContain("A message opening `[Discussing again …]`");
    expect(manager()).toContain("no new order, permission or approval");
    expect(manager()).toContain("Talk with him; don't log at him.");
    for (const moment of ["- He gives work:", "- He asks or thinks aloud: discuss.", "- While you work:", "- Bad news or your mistake:", "- Report: result first,"]) expect(manager()).toContain(moment);
    expect(manager()).toContain("not told: neutral, never guess Pak, Bu or a gender");
    expect(manager()).toContain("entirely in his language (progress notes too)");
    expect(manager()).toContain("`claude-manager guide plain-words`");
    expect(manager()).toContain('one short "Detail teknis" line at the end');
    expect(manager()).toContain("Ask nothing unless the rule above allows it, then one yes/no question with your recommendation; never end with an offer or a question out of habit.");
  });
});

describe("effort", () => {
  test("renders for roles that set it and is absent for the manager", () => {
    expect(renderRole(role("reviewer"), PRESET_ROLES)).toContain("\neffort: high\n");
    expect(renderRole(role("tester"), PRESET_ROLES)).toContain("\neffort: medium\n");
    expect(renderRole(role("manager"), PRESET_ROLES)).not.toContain("effort:");
    expect(renderRole(role("researcher"), PRESET_ROLES)).not.toContain("effort:");
  });

  test("an invalid effort is a CliError; an override reaches the installed file and --effort works", async () => {
    expect(() => parseOverrideField("effort", "turbo")).toThrow("effort must be one of low, medium, high, xhigh, max");
    await quiet(["install"]);
    await quiet(["roles", "edit", "coder", "--effort", "xhigh"]);
    expect((await loadConfig()).roleOverrides?.coder?.effort).toBe("xhigh");
    expect(readFileSync(join(ctx.claude, "agents", "coder.md"), "utf8")).toContain("\neffort: xhigh\n");
    await quiet(["roles", "edit", "coder", "--effort", "medium"]);
    expect((await loadConfig()).roleOverrides).toBeUndefined();
  });
});

describe("{{WORKER_RULES}} placeholder and default_changed", () => {
  test("a custom role gets the shared rules only when its prompt has the placeholder", () => {
    const base = { name: "ui-ux", tier: "work" as const, description: "UI", tools: ["Read"], source: "custom" as const };
    expect(renderRole({ ...base, prompt: "Mine." }, PRESET_ROLES)).not.toContain("STATUS: DONE");
    expect(renderRole({ ...base, prompt: "Mine.\n{{WORKER_RULES}}" }, PRESET_ROLES)).toContain("STATUS: DONE | PARTIAL | BLOCKED | FAILED");
  });

  test("default_changed: false with no override and right after saving; true once the default hash differs; Keep mine clears it", async () => {
    await quiet(["install"]);
    const detail = async () => (await buildAgentDetail(await loadConfig(), "coder", [], { cwd: ctx.home }))!;
    expect((await detail()).default_changed).toBe(false);
    writeFileSync(join(ctx.home, "p.md"), "My coder prompt");
    await quiet(["roles", "edit", "coder", "--prompt-file", join(ctx.home, "p.md")]);
    expect((await detail()).default_changed).toBe(false);
    // Stub "the default prompt changed since the override was saved": point basedOn at another hash.
    const raw = JSON.parse(readFileSync(configPath(), "utf8"));
    raw.roleOverrides.coder.basedOn = "0".repeat(64);
    writeFileSync(configPath(), JSON.stringify(raw));
    expect((await detail()).default_changed).toBe(true);
    const listed = async (n: string) => (await buildAgents(await loadConfig(), [], { cwd: ctx.home })).items.find((r) => r.name === n)!;
    expect((await listed("coder")).default_changed).toBe(true);
    expect((await listed("reviewer")).default_changed).toBe(false);
    const kept = updateRole(await loadConfig(), "coder", { based_on: true });
    expect(kept.roleOverrides?.coder?.basedOn).not.toBe("0".repeat(64));
    expect(kept.roleOverrides?.coder?.prompt).toBe("My coder prompt");
    expect(() => updateRole(kept, "coder", { based_on: false as never })).toThrow("based_on must be true");
  });
});

describe("targeted tests by default", () => {
  test.each(["manager", "coder", "tester", "reviewer"])("%s text says targeted tests, never the full suite as routine", (name) => {
    const text = renderRole(role(name), PRESET_ROLES);
    expect(text).toMatch(/targeted tests/i);
    expect(text).toContain("full suite");
    expect(text).toContain("targeted run");
    expect(text).not.toMatch(/once at the end|full suite once|suite once/i);
    expect(text).not.toMatch(/rerun after every edit/);
  });

  test("the shared rule names the command and the two cases that allow the full suite", () => {
    expect(WORKER_RULES).toContain("claude-manager test --changed");
    expect(WORKER_RULES).toMatch(/owner's explicit order or in CI\. Don't ask for it; go on with targeted tests\./);
    expect(role("manager").prompt).not.toMatch(/one-line ask|ask back/);
  });

  test("the manager asks only about money, what can't be undone, or what only the owner can know", () => {
    const text = role("manager").prompt;
    expect(text).toContain("Ask the owner only about money, what can't be undone, or what only he can know. Taste: choose, say what you chose, offer to change it.");
    expect(text).toContain("discuss. Give your own view and why, disagree when you should. No report form.");
  });
});
