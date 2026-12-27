import { afterEach, describe, expect, test } from "bun:test";
import { BookOpen, Bot, Brain, BellRing, CircleHelp, CircleStop, ClipboardList, Coins, History, ImageIcon, LayoutDashboard, Link, ListChecks, ListPlus, ListTodo, MessagesSquare, Moon, Network, Plug, Search, Send, ShieldCheck, SlidersHorizontal, Sparkles, SquareTerminal, Globe, Timer, Volume2, Wrench } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { ToolRow } from "../src/web/components/manager.chat.tool.tsx";
import { actOfTool } from "../src/web/lib/act.ts";
import { toolLine } from "../src/web/lib/chat.tool.line.ts";
import { toolIcon } from "../src/web/lib/icon.map.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { stepWords } from "../src/web/lib/workspace.turn.ts";

afterEach(() => setCurrentLang("en"));

const call = (name: string, input: object = {}, status: ToolCall["status"] = "done"): ToolCall => ({ id: `${name}-${Math.random()}`, name, input, status, startedAt: 1000, endedAt: 3000 });
const text = (name: string, input: object = {}, status?: ToolCall["status"]) => toolLine(call(name, input, status)).text;
const both = (name: string, input: object = {}, status?: ToolCall["status"]) => {
  const en = text(name, input, status);
  setCurrentLang("id");
  const id = text(name, input, status);
  setCurrentLang("en");
  return [en, id];
};

describe("the table of tools", () => {
  const rows = [
    ["TaskCreate", ListPlus, "plan"], ["TaskUpdate", ListChecks, "plan"], ["TaskGet", ListTodo, "plan"], ["TaskList", ListTodo, "plan"], ["TodoRead", ListTodo, "plan"],
    ["TaskStop", CircleStop, "tool"], ["SendMessage", Send, "send"], ["Skill", Sparkles, "tool"], ["ToolSearch", Search, "look"],
    ["BashOutput", SquareTerminal, "run"], ["KillShell", CircleStop, "run"],
    ["mcp__cm__brain_search", Brain, "brain"], ["mcp__cm__brain_recall", Brain, "brain"], ["mcp__cm__chat_recall", History, "brain"],
    ["mcp__cm__telegram_send", Send, "send"], ["mcp__cm__peer_ask_owner", MessagesSquare, "send"],
    ["mcp__cm__central_report", Send, "send"], ["mcp__cm__node_report", Send, "send"], ["mcp__cm__feedback_send", Send, "send"],
    ["mcp__cm__browser_page", Globe, "web"], ["mcp__cm__terminal_run", SquareTerminal, "run"],
    ["mcp__cm__request_policy_change", ShieldCheck, "tool"], ["mcp__cm__grant_worker", ShieldCheck, "tool"], ["mcp__cm__list_grants", ShieldCheck, "tool"], ["mcp__cm__record_decision", ShieldCheck, "tool"],
    ["mcp__cm__request_decide", ClipboardList, "plan"], ["mcp__cm__requests_pending", ClipboardList, "plan"], ["mcp__cm__tasks_close", ClipboardList, "plan"],
    ["mcp__cm__owner_question", CircleHelp, "send"], ["mcp__cm__remind_add", BellRing, "plan"], ["mcp__cm__job_report", Timer, "plan"],
    ["mcp__cm__speak", Volume2, "speak"], ["mcp__cm__voice_use", Volume2, "speak"], ["mcp__cm__proof_share", ImageIcon, "send"],
    ["mcp__cm__list_workers", Bot, "look"], ["mcp__cm__status", Bot, "look"], ["mcp__cm__app_read", LayoutDashboard, "look"], ["mcp__cm__usage", Coins, "look"], ["mcp__cm__guide", BookOpen, "look"],
    ["mcp__cm__app_change", SlidersHorizontal, "tool"], ["mcp__cm__sleep", Moon, "tool"], ["mcp__cm__open_link", Link, "look"],
    ["mcp__cm__approve", ShieldCheck, "tool"], ["mcp__cm__show_owner", ImageIcon, "send"], ["mcp__cm__drive_dashboard", LayoutDashboard, "tool"],
    ["mcp__cm__manager_switch_division", Network, "tool"], ["mcp__cm__central_delegate", Send, "send"], ["mcp__cm__central_overview", LayoutDashboard, "look"],
  ] as const;
  test("every tool has its own icon and act, and words without its raw name", () => {
    for (const [name, icon, act] of rows) {
      expect([name, toolIcon(name), actOfTool(name)]).toEqual([name, icon, act]);
      expect([Wrench, Plug]).not.toContain(toolIcon(name));
      for (const line of both(name)) expect(line).not.toContain(name.split("__").at(-1)!);
    }
  });
  test("other servers and unknown tools stay as they were", () => {
    expect([toolIcon("mcp__db__query"), actOfTool("mcp__db__query"), text("mcp__db__query", { query: "q" })]).toEqual([Plug, "tool", "query (db) q"]);
    expect([toolIcon("Foo"), actOfTool("Foo"), text("Foo")]).toEqual([Wrench, "tool", "Foo"]);
    expect([toolIcon("mcp__playwright__browser_click"), actOfTool("mcp__playwright__browser_click")]).toEqual([Plug, "web"]);
  });
  test("a helper's step is said without the raw name too", () => {
    expect(["TaskList", "SendMessage", "mcp__cm__brain_add", "Skill", "Foo"].map(stepWords)).toEqual(["Updating its plan", "Sending a message", "Checking its notes", "Using a tool", "Using Foo"]);
  });
});

describe("the words of a step", () => {
  test("tasks", () => {
    expect(both("TaskUpdate", { status: "completed" })).toEqual(["Finished a task", "Menyelesaikan tugas"]);
    expect(text("TaskUpdate", { status: "in_progress" })).toBe("Updated a task");
    expect(text("TaskCreate", { subject: "Fix login" })).toBe("Added a task: Fix login");
    expect(text("TaskCreate")).toBe("Added a task");
    expect(both("TaskCreate", { subject: "Fix login" }, "error")).toEqual(["Couldn't add a task: Fix login", "Gagal menambah tugas: Fix login"]);
  });
  test("a summary and a skill name come from the input", () => {
    expect(both("SendMessage", { summary: "Longer label" })).toEqual(["Sent a message: Longer label", "Mengirim pesan: Longer label"]);
    expect(both("Skill", { skill: "simplify" })).toEqual(["Used the skill simplify", "Memakai skill simplify"]);
    expect(text("Skill")).toBe("Used a skill");
  });
  test("a failed step never reads as a success", () => {
    for (const name of ["TaskUpdate", "mcp__cm__speak", "mcp__cm__peer_send", "mcp__cm__usage", "mcp__cm__sleep"]) {
      const [en, id] = both(name, {}, "error");
      expect(en).toStartWith("Couldn't ");
      expect(id).toStartWith("Gagal ");
    }
  });
  test("privacy mode shortens paths in a subject or summary", () => {
    for (const [name, input] of [["TaskCreate", { subject: "Fix /Users/me/app/a.ts" }], ["SendMessage", { summary: "See /Users/me/app/a.ts" }]] as const) {
      expect(toolLine(call(name, input), true).text).toEndWith("…/a.ts");
      expect(toolLine(call(name, input), false).text).toContain("/Users/me/app/a.ts");
    }
  });
});

describe("the icons of a row and a group", () => {
  const acts = (html: string) => [...html.matchAll(/data-act="(\w+)"/g)].map((m) => m[1]);
  test("while it runs the left icon is the one moving picture, the time on the right", () => {
    const html = renderToStaticMarkup(<ToolRow tool={call("SendMessage", { summary: "Longer label" }, "running")} />);
    expect(acts(html)).toEqual(["send"]);
    expect(html.indexOf('data-act="send"')).toBeLessThan(html.indexOf("Sent a message"));
    expect(html).toContain('aria-label="Sending a message"');
    expect(html).not.toContain("lucide-send");
    expect(html.indexOf("tabular-nums")).toBeGreaterThan(html.indexOf("Sent a message"));
  });
  test("when it ends the still icon is back, with the check on the right", () => {
    const html = renderToStaticMarkup(<ToolRow tool={call("SendMessage", {}, "done")} />);
    expect(acts(html)).toEqual([]);
    expect(html.indexOf("lucide-send")).toBeLessThan(html.indexOf("Sent a message"));
    expect(html.indexOf('aria-label="done"')).toBeGreaterThan(html.indexOf("Sent a message"));
  });
  const header = (names: string[]) => {
    const html = renderToStaticMarkup(<ToolGroup tools={names.map((n) => call(n))} />);
    return [...html.slice(0, html.indexOf("work step")).matchAll(/lucide lucide-([a-z-]+)/g)].map((m) => m[1]).slice(1);
  };
  test("a group shows at most three kinds, the most frequent first, a tie by first appearance", () => {
    expect(header(["Bash", "Bash", "Read", "TaskUpdate", "Bash", "Read", "Grep", "Bash"])).toEqual(["square-terminal", "file-text", "list-checks"]);
  });
  test("one kind is one icon", () => {
    expect(header(["Bash", "Bash", "Bash"])).toEqual(["square-terminal"]);
  });
});
