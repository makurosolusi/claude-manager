import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Topic } from "../src/board/board.types.ts";
import { TopicTag, topicOfRun, topicOfStep } from "../src/web/components/topic.tag.tsx";
import { WorkerChip } from "../src/web/components/workspace.activity.tsx";
import { WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import { focusTopic, focusedTopic, subscribeTopicFocus, toggleTopic } from "../src/web/lib/topic.focus.ts";

// test-only fixtures
const topics: Topic[] = [
  { id: 7, name: "Login page", hue: 0, steps: [8, 9], runs: ["call-1"] },
  { id: 12, name: "Footer", hue: 3, steps: [], runs: ["task-2"] },
];
const bot = { taskId: "task-1", toolUseId: "call-1", name: "coder", nickname: "Cody", step: "Reading files", since: "2026-12-24T10:00:00Z" };

describe("topic of a step or a helper", () => {
  test("a step and its request resolve to the request; an unknown id to none", () => {
    expect(topicOfStep(topics, "T-9")?.id).toBe(7);
    expect(topicOfStep(topics, "T-12")?.id).toBe(12);
    expect(topicOfStep(topics, "T-99")).toBeUndefined();
    expect(topicOfStep(undefined, "T-9")).toBeUndefined();
  });
  test("a run is found by its call id or its task id", () => {
    expect(topicOfRun(topics, "call-1", "task-1")?.id).toBe(7);
    expect(topicOfRun(topics, undefined, "task-2")?.id).toBe(12);
    expect(topicOfRun(topics, undefined, "other")).toBeUndefined();
  });
});

describe("TopicTag", () => {
  test("a dot in the request's colour, the name as normal text, 'About' for screen readers", () => {
    const html = renderToStaticMarkup(<TopicTag topic={topics[0]!} hidePaths={false} />);
    expect(html).toContain('<span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-(--bot-violet)"></span>');
    expect(html).toContain('<span class="sr-only">About: </span>Login page');
  });
  test("paths in the name are masked in privacy mode", () => {
    expect(renderToStaticMarkup(<TopicTag topic={{ name: "Edit /Users/me/secret/app.ts" }} hidePaths />)).not.toContain("/Users/me");
  });
  test("a helper's row and its label name the request", () => {
    const html = renderToStaticMarkup(<WorkerChip bot={bot} layout="row" topic={topics[0]} hidePaths={false} onOpenWorker={() => {}} />);
    expect(html).toContain("Login page");
    expect(html).toContain('aria-label="Cody, Reading files. About: Login page. Open its live view"');
  });
  test("a task in Work says which request it belongs to", () => {
    const board = { managerId: "m1", now: [], steps: [{ id: "T-8", text: "Build the form", state: "next" }], topics } as unknown as Board;
    expect(renderToStaticMarkup(<WorkBody board={board} />)).toContain("Login page");
  });
});

describe("the chosen request", () => {
  test("kept per chat; a second click clears it; listeners hear each change once", () => {
    let heard = 0;
    const off = subscribeTopicFocus(() => heard++);
    toggleTopic("chat-a", 7);
    focusTopic("chat-a", 7);
    expect(focusedTopic("chat-a")).toBe(7);
    expect(focusedTopic("chat-b")).toBeNull();
    toggleTopic("chat-a", 12);
    expect(focusedTopic("chat-a")).toBe(12);
    toggleTopic("chat-a", 12);
    expect(focusedTopic("chat-a")).toBeNull();
    expect(heard).toBe(3);
    off();
    focusTopic("chat-a", 7);
    focusTopic("chat-a", null);
    expect(heard).toBe(3);
  });
});
