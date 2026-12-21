import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// QC21 (T-756): the Conversation button only renders when the composer gets a managerId
// (workspace.composer.tsx: `managerId && !blockedReason && <ConversationButton .../>`).
// Every composer in a live chat must pass it, or the owner never sees the button.
const element = (file: string): string => {
  const src = readFileSync(new URL(`../src/web/components/${file}`, import.meta.url), "utf8");
  const start = src.indexOf("<WorkspaceComposer");
  const end = src.indexOf("chips=", start); // props before the chips (a chip's own managerId is not the composer's)
  return src.slice(start, end);
};

test("the active chat's composer is given the manager id, so the Conversation button shows", () => {
  expect(element("workspace.active.tsx")).toMatch(/\bmanagerId=\{/);
});
