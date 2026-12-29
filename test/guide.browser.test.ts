import { describe, expect, test } from "bun:test";
import { commands } from "../src/commands/commands.registry.ts";
import { BROWSER_RULES, browserSkillSection } from "../src/guide/guide.browser.ts";
import { renderSkill } from "../src/guide/guide.skill.ts";
import { TOPICS, topicOf } from "../src/guide/guide.topics.ts";

describe("browser guide", () => {
  test("the topic exists and its aliases open it", () => {
    expect(TOPICS.browser?.text.length).toBeGreaterThan(1);
    expect(topicOf("browser")).toBe("browser");
    expect(topicOf("chrome")).toBe("browser");
  });

  test("the rules state the exit-75 flow, the safety rules and the one-time login", () => {
    const text = BROWSER_RULES.join("\n");
    expect(text).toContain("browser open <url> --profile <name> --task");
    expect(text).toContain("Exit 75");
    expect(text).toContain("browser wait");
    expect(text).toContain("Never call agent-browser directly");
    expect(text).toContain("stream port");
    expect(text).toContain("http and https");
    expect(text).toContain("browser login <profile>");
    expect(text).toContain("browser close");
  });

  test("the rules cover attaching to an owner-started browser and the blocked debugging-port verbs", () => {
    const text = BROWSER_RULES.join("\n");
    expect(text).toContain("A browser the owner started");
    expect(text).toContain("--session <id>");
    expect(text).toContain("browser needs-you");
    expect(text).toContain("You cannot close it");
    for (const verb of ["get cdp-url", "connect", "--cdp", "inspect", "dashboard"]) expect(text).toContain(`\`${verb}\``);
  });

  test("the rules cover uploads and the per-session downloads folder", () => {
    const text = BROWSER_RULES.join("\n");
    expect(text).toContain("browser upload <ref> <file>");
    expect(text).toContain("browser downloads");
    expect(text).toContain("never in ~/Downloads");
  });

  test("the rules cover recording: the default, the order above 30 s and the Telegram video", () => {
    const text = BROWSER_RULES.join("\n");
    expect(text).toContain("claude-manager browser record");
    expect(text).toContain("10 s by default");
    expect(text).toContain("--owner-ordered");
    expect(text).toContain("up to 120 s");
    expect(text).toContain("telegram_video");
    expect(commands.find((c) => c.name === "telegram")!.usage).toContain("telegram video <path>");
  });

  test("the skill carries the browser section and stays one skill within its line limit", () => {
    const skill = renderSkill(commands, "/opt/claude-manager");
    expect(skill).toContain("# Browse the web");
    for (const line of browserSkillSection().filter(Boolean)) expect(skill).toContain(line);
    expect(skill.match(/^name: /gm)).toHaveLength(1);
    expect(skill.split("\n").length).toBeLessThan(178); // +1: the speak command's line; +2: the drive intent and command lines (T-838); +1: tools; +2: the desktop command and guide topic (T-2081); +2: the rethink command and guide topic (T-2256)
  });
});
