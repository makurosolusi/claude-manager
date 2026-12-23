import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// QC21 (T-756): the voice button only offers a conversation when the composer gets a managerId
// (workspace.composer.tsx: `<VoiceButton canConverse={!!managerId && !blockedReason} .../>`).
// Every composer in a live chat must pass it, or the owner never sees it.
const element = (file: string): string => {
  const src = readFileSync(new URL(`../src/web/components/${file}`, import.meta.url), "utf8");
  const start = src.indexOf("<WorkspaceComposer");
  const end = src.indexOf("options=", start); // props before the Options button (its own props are not the composer's)
  return src.slice(start, end);
};

test("the active chat's composer is given the manager id, so a conversation can be started", () => {
  expect(element("workspace.active.foot.tsx")).toMatch(/\bmanagerId=\{/);
});
