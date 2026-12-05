import { describe, expect, test } from "bun:test";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import { notIncludedReason, renderAgentDraft, titleOf } from "../src/market/market.publish.render.ts";
import { scrubText, type MachineNames } from "../src/market/market.publish.scrub.ts";
import { bumpVersion, findPublished, isUnchanged, nextVersion, savePublished, uploadSha } from "../src/market/market.published.ts";
import { MARKET_URL } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const WHO: MachineNames = { username: "dewi", hostname: "dewi-mbp", home: "/Users/dewi" }; // test-only

async function withRoles(): Promise<Config> {
  const c = await loadConfig();
  return {
    ...c,
    customRoles: {
      "code-reviewer": { tier: "think", description: "Reviews diffs for bugs. Use when a change is ready for review.", tools: ["Read", "Grep", "Glob"], prompt: "Review the diff and report bugs with file:line." },
      "hired-one": { tier: "work", description: "Someone else's agent from the market.", tools: ["Read"], prompt: "x", origin: { source: "market", ref: "market.example.com/bob/x", version: "1.0.0", upstreamSha256: "a".repeat(64), hiredAt: "2026-01-01T00:00:00Z" } },
    },
    roleModels: { "code-reviewer": "claude-opus-4-5-20251101" },
    roleOverrides: { "code-reviewer": { icon: "bot:owl:teal" } },
  } as Config;
}

describe("render a local agent for the market", () => {
  test("agent.md is the agent as it runs here, with the slug as name and the tier alias instead of a pinned model", async () => {
    const d = renderAgentDraft(await withRoles(), "code-reviewer", { slug: "pr-reviewer" });
    expect(d.agentMd).toStartWith("---\nname: pr-reviewer\ndescription: \"Reviews diffs for bugs. Use when a change is ready for review.\"\nmodel: opus\ntools: Read, Grep, Glob\n---\n");
    expect(d.agentMd).toContain("Review the diff and report bugs with file:line.");
    expect(d.agentMd).not.toContain("claude-opus-4-5");
    expect(d.listing).toEqual({ title: "Pr reviewer", summary: "Reviews diffs for bugs. Use when a change is ready for review.", category: "general", tags: [], license: "MIT", iconKind: "bot", iconRef: "owl:teal" });
    expect([d.tools, d.tier]).toEqual([["Read", "Grep", "Glob"], "think"]);
  });

  test("presets, built-ins and hired agents are not included", async () => {
    const c = await withRoles();
    expect(notIncludedReason(c, "code-reviewer")).toBeNull();
    expect(notIncludedReason(c, "Explore")).toBe("built-in Claude Code agent");
    expect(notIncludedReason(c, "manager")).toBe("preset agent");
    expect(notIncludedReason(c, "hired-one")).toContain("hired from a market");
    expect(() => renderAgentDraft(c, "hired-one")).toThrow("cannot publish");
    expect(() => renderAgentDraft(c, "code-reviewer", { slug: "Bad Slug" })).toThrow("kebab-case");
  });

  test("titles", () => {
    expect(titleOf("code-reviewer")).toBe("Code reviewer");
  });
});

describe("scrub", () => {
  const rules = (text: string) => scrubText(text, "agent.md", WHO).map((f) => `${f.level}:${f.rule}`);

  test("refuses secrets, home paths (macOS, Linux, Windows, this machine) and emails; masks secrets in the excerpt", () => {
    const token = "ghp_" + "a1B2".repeat(8);
    const f = scrubText(`use GH_TOKEN=${token} here`, "agent.md", WHO);
    expect(f.map((x) => x.rule)).toEqual(["secret"]);
    expect(f[0]!.excerpt).not.toContain(token);
    expect(rules("read /Users/sam/notes.md")).toEqual(["refuse:home-path"]);
    expect(rules("read /home/sam/notes.md")).toEqual(["refuse:home-path"]);
    expect(rules("open C:\\Users\\sam\\notes.md")).toEqual(["refuse:home-path"]);
    expect(rules("mail me at sam@example.org")).toEqual(["refuse:email"]);
    expect(scrubText("x /opt/me/y", "agent.md", { ...WHO, home: "/opt/me" }).map((x) => x.rule)).toEqual(["home-path"]);
  });

  test("warns on the user or host name; ordinary text, ~/ paths and git@ remotes pass", () => {
    expect(rules("ask Dewi first")).toEqual(["warn:username"]);
    expect(rules("runs on dewi-mbp")).toEqual(["warn:username", "warn:hostname"]);
    expect(rules("Check ~/.config and /Users/Shared/x, run git status, ask the reviewer.")).toEqual([]);
    expect(rules("dewitt is not dewi-like")).toEqual(["warn:username"]); // "dewi-like": a whole word before the hyphen
    expect(rules("nothing here")).toEqual([]);
  });

  test("the rendered prompt of a plain custom agent is clean", async () => {
    const d = renderAgentDraft(await withRoles(), "code-reviewer");
    expect(scrubText(d.agentMd, "agent.md", WHO)).toEqual([]);
  });
});

describe("published links and the version rule", () => {
  test("first 1.0.0; tools or tier change -> minor; anything else -> patch; major on request; unknown tools are no change", () => {
    expect(nextVersion(undefined, { tools: ["Read"] })).toBe("1.0.0");
    const prev = { version: "1.2.3", tools: ["Read"], tier: "work" };
    expect(nextVersion(prev, { tools: ["Read"], tier: "work" })).toBe("1.2.4");
    expect(nextVersion(prev, { tools: ["Read", "Bash"], tier: "work" })).toBe("1.3.0");
    expect(nextVersion(prev, { tools: ["Read"], tier: "think" })).toBe("1.3.0");
    expect(nextVersion(prev, { tools: ["Read"] }, true)).toBe("2.0.0");
    expect(nextVersion({ version: "1.0.0" }, { tools: ["Read"], tier: "work" })).toBe("1.0.1");
    expect(nextVersion({ version: "0.0.0" }, {})).toBe("1.0.0");
    expect(nextVersion({ version: "1.0.0", members: ["a"] }, { members: ["a", "b"] })).toBe("1.1.0");
    expect(bumpVersion("1.0.0-beta.1", "patch")).toBe("1.0.1");
    expect(() => bumpVersion("x", "patch")).toThrow("not semver");
  });

  test("links are saved per market, kind and local name; the hash tells unchanged", async () => {
    const sha = uploadSha("agent text");
    await savePublished({ kind: "agent", market: `${MARKET_URL}/`, local: "a", id: "ana/a", version: "1.0.0", sha256: sha, status: "listed", at: "2026-12-06T00:00:00Z" });
    await savePublished({ kind: "pack", market: MARKET_URL, local: "a", id: "ana/a", version: "1.0.0", sha256: "x", status: "listed", at: "2026-12-06T00:00:00Z" });
    const link = findPublished(MARKET_URL, "agent", "a");
    expect(link?.market).toBe(MARKET_URL);
    expect(isUnchanged(link, sha)).toBe(true);
    expect(isUnchanged(link, uploadSha("other"))).toBe(false);
    expect(isUnchanged({ ...link!, sha256: "" }, "")).toBe(false);
    await savePublished({ ...link!, version: "1.0.1" });
    expect(findPublished(MARKET_URL, "agent", "a")?.version).toBe("1.0.1");
    expect(findPublished(MARKET_URL, "pack", "a")?.sha256).toBe("x");
  });

  test("concurrent saves keep every link (the read-modify-write is locked)", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => savePublished({ kind: "agent", market: MARKET_URL, local: `a${i}`, id: `ana/a${i}`, version: "1.0.0", sha256: "x", status: "listed", at: "2026-12-06T00:00:00Z" })));
    expect(Array.from({ length: 8 }, (_, i) => findPublished(MARKET_URL, "agent", `a${i}`)?.id)).toEqual(Array.from({ length: 8 }, (_, i) => `ana/a${i}`));
  });
});
