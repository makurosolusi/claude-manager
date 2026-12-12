import { describe, expect, test } from "bun:test";
import { mapCommandUser } from "../src/host/chat.events.tasks.ts";
import { newMapState } from "../src/host/chat.events.ts";

// Browser AFTER run of the chat redesign (branch feature/chat-system-cards, d0cfba56; seed /private/tmp/claude/sysmsg-seed.ts).
const CLI = "[claude-manager] Message sent with the command line by cli:\n";
const ADDENDUM = "Addendum to the order above: skip item 5 for now.";

describe("chat redesign: bugs the browser run still shows", () => {
  test("a CLI message right after a compaction boundary is not taken for the compaction summary", () => {
    // Browser: the divider's "View summary" opens with the addendum text, and no addendum card exists.
    const st = newMapState();
    st.compact = {}; // as after `system/compact_boundary`
    const ev = mapCommandUser({ isSynthetic: true, uuid: "u1" }, CLI + ADDENDUM, st);
    expect(ev && "summary" in ev ? ev.summary : undefined).toBeUndefined();
  });
});
