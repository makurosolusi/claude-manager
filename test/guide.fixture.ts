import type { GuideState } from "../src/guide/guide.state.ts";

/** test-only: a manager session with two workers, protection sending asks to the manager, one grant. */
export const STATE: GuideState = {
  cli: "claude-manager", absoluteCli: "/opt/app/bin/claude-manager", project: "/work/shop",
  who: { role: "manager", started: "by a person running claude", session: "11111111-2222-4333-8444-555555555555" },
  workers: [{ id: "a1", type: "coder", state: "working", idleMin: 0 }, { id: "a2", type: "reviewer", state: "stalled", idleMin: 9 }],
  agents: [{ name: "coder", tier: "work", about: "Implements features and fixes" }, { name: "reviewer", tier: "work", about: "Reviews changes" }],
  otherAgents: ["my-helper"],
  protection: {
    mode: "manager", on: true, goesTo: "manager", self: { row: "main", asks: ["push", "delete"], blocked: ["secrets"], allowed: [] },
    rows: [{ row: "coder", asks: ["git", "push"], blocked: ["secrets"], allowed: ["edit"] }, { row: "unknown", asks: ["git"], blocked: [], allowed: [] }],
    delegate: { caps: ["git", "shell"], maxTtlMin: 720 }, order: [],
  },
  sleep: { on: false }, budget: { on: true, dailyUsd: 20, spentTodayUsd: 3.5, level: "ok" }, host: { running: false, managers: 1 },
  versions: { cli: "9.9.9", live: "9.9.9" }, grants: [{ id: "g1234567-x", row: "coder", cap: "git", until: "2099-01-01T10:00:00.000Z", by: "manager" }], problems: [],
};
