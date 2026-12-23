import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatOptionsView } from "../src/web/components/workspace.chips.tsx";
import { Starters } from "../src/web/components/workspace.empty.tsx";
import { CENTRAL_AGENT_HINT, CENTRAL_NAME, CENTRAL_PLACEHOLDER, CENTRAL_STARTERS, chatHeader, isCentralChat, isCentralRow, replyPlaceholder } from "../src/web/lib/central.ts";
import { callNameOf } from "../src/web/lib/manager.callname.ts";
import { STARTERS } from "../src/web/lib/workspace.model.ts";

// T-857: Central reads as Central everywhere, not as an ordinary project chat.

const LIST = [{ id: "m1", agent: "manager" }, { id: "c1", agent: "central", central: true as const }];

test("Central is known by its flag or its agent", () => {
  expect(isCentralRow({ central: true })).toBe(true);
  expect(isCentralRow({ agent: "central" })).toBe(true);
  expect(isCentralRow({ agent: "manager" })).toBe(false);
  expect(isCentralRow(undefined)).toBe(false);
  expect(isCentralChat("c1", LIST)).toBe(true);
  expect(isCentralChat("m1", LIST)).toBe(false);
  expect(isCentralChat(null, LIST)).toBe(false);
});

test("the header reads Central with no project before it; other chats keep theirs", () => {
  expect(chatHeader(true, "Chat", "claude-manager")).toEqual({ title: "Central", project: undefined });
  expect(chatHeader(false, "Fix login", "claude-manager")).toEqual({ title: "Fix login", project: "claude-manager" });
});

test("Central's fixed name replaces its random call name (sidebar, header, team strip)", () => {
  expect(callNameOf({ agent: "central", callName: "worm", central: true })).toBe(CENTRAL_NAME);
  expect(callNameOf({ agent: "central", callName: "worm" }, "Max")).toBe("Central");
  expect(callNameOf({ agent: "manager", callName: "worm" })).toBe("worm");
});

test("the composer says Talk to Central; other chats reply to their manager", () => {
  expect(replyPlaceholder(true, "worm")).toBe(CENTRAL_PLACEHOLDER);
  expect(CENTRAL_PLACEHOLDER).toBe("Talk to Central…");
  expect(replyPlaceholder(false, "worm")).toBe("Reply to worm…");
});

test("Options names Central's fixed role with its reason, not the Plain Claude switcher", () => {
  const html = renderToStaticMarkup(<ChatOptionsView role={{ fixed: CENTRAL_NAME, reason: CENTRAL_AGENT_HINT }} model={{ picked: undefined, name: undefined, busy: false, onPick: () => {} }}
    mode={{ shown: null, isDefault: false, running: null, usual: null, onPick: () => {} }} />);
  expect(html).toContain('aria-label="Options: Central, Default, Default"');
  expect(html).toContain(`Role: Central. ${CENTRAL_AGENT_HINT}`);
  expect(html).not.toContain("Plain Claude");
  expect(html).not.toContain("Choose who answers");
});

test("Central's empty chat offers owner questions across projects, not the project starters", () => {
  const html = renderToStaticMarkup(<Starters central onPick={() => {}} />);
  const starters = Object.values(CENTRAL_STARTERS());
  expect(starters.map((s) => s.label)).toEqual(["Summarise all projects", "What should we focus on this week?", "Let's think through a strategy"]);
  for (const s of starters)expect(html).toContain(s.label.replace("'", "&#x27;"));
  for (const s of STARTERS) expect(html).not.toContain(s.label);
  const project = renderToStaticMarkup(<Starters onPick={() => {}} />);
  expect(project).toContain("Explain this project");
});
