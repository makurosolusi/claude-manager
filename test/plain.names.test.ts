import { expect, test } from "bun:test";
import { chatName, jobName, managerName, stopWords } from "../src/web/lib/plain.names.ts";

test("a missing name is said in words, never as the id", () => {
  expect(managerName("5fcdb4fc-654984d85696")).toBe("a manager that is gone");
  expect(managerName("5fcdb4fc", () => "Parrot")).toBe("Parrot");
  expect(chatName(null)).toBe("Untitled chat");
  expect(chatName("  ")).toBe("Untitled chat");
  expect(chatName(null, "2026-01-02T03:04:00Z")).toStartWith("Untitled chat, ");
  expect(chatName("Fix login", "2026-01-02T03:04:00Z")).toBe("Fix login");
  expect(jobName()).toBe("Scheduled job");
  expect(jobName({ type: "schedule", agent: "coder", brief: "x" })).toBe("coder");
});

test("a stop code is a few words, an unknown one too", () => {
  expect(stopWords("max_tokens")).toBe("Reply too long");
  expect(stopWords("brand_new_code")).toBe("Stopped for another reason");
});
