import { afterAll, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { jobSentence } from "../src/web/lib/job.sentence.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import type { JobView } from "../src/web/lib/jobs.client.ts";

afterAll(closeManagersSocket);

const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const paused: JobView = {
  id: "j1", type: "schedule", agent: "writer", project: "/work/acme/app", brief: "summarise sales", schedule: { at: "13:00", tz: "UTC" },
  caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 }, expiresAt: "2026-12-09T10:00:00.000Z", status: "paused", pauseReason: "owner",
  runs: 0, failStreak: 0, createdBy: "owner", createdAt: "2026-12-02T08:00:00.000Z", updatedAt: "2026-12-02T08:00:00.000Z", spentToday: 0, waitingForOk: false,
};

// With the background service off, resuming the job would not run it: no run time may be promised.
test("a paused job promises no run time while the background service is off", () => {
  try {
    setCurrentLang("id");
    expect(jobSentence(paused, NOW, true).text).not.toContain("3 jam lagi");
    setCurrentLang("en");
    expect(jobSentence(paused, NOW, true).text).not.toContain("in 3h");
  } finally {
    setCurrentLang("en");
  }
});
