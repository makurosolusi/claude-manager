import { getRun } from "../jobs/job.ledger.ts";
import { finishRun, getJobOrRemoved, listJobs } from "../jobs/job.store.ts";
import { isEndless } from "../jobs/job.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// job_* tools: a host manager closes the job runs it was woken for and can see what is scheduled in its project.
// Jobs are created, resumed and extended by the owner only; a manager can't change them from here.

export interface JobToolDeps {
  managerId: string;
  project?: string;
}

const RUN_RE = /^r\d+$/;
const REPORT_STATUSES = ["ok", "failed"];
const ANSWER_MAX = 4000;

export function jobTools(d: JobToolDeps): McpTool[] {
  return [
    {
      name: "job_report",
      description: "Close the scheduled job run you were woken for (the wake text names the run id, like r17). Call it once, after the worker reports: status ok or failed, and a one-paragraph summary of what was done or what went wrong. When the wake text asks for the whole result (a scheduled request, job type ask), also give it in answer: it is what the owner receives.",
      inputSchema: {
        type: "object",
        properties: { runId: { type: "string", description: "run id like r17" }, status: { enum: REPORT_STATUSES }, summary: { type: "string", maxLength: 500 }, answer: { type: "string", maxLength: ANSWER_MAX, description: "the whole result, only for a scheduled request (job type ask)" } },
        required: ["runId", "status", "summary"],
      },
      async handler(args) {
        const { runId, status, summary, answer } = args;
        if (typeof runId !== "string" || !RUN_RE.test(runId)) return toolError("runId must look like r17.");
        if (typeof status !== "string" || !REPORT_STATUSES.includes(status)) return toolError(`status must be one of: ${REPORT_STATUSES.join(", ")}.`);
        if (typeof summary !== "string" || !summary.trim()) return toolError("summary is required: one paragraph on the result.");
        if (answer !== undefined && (typeof answer !== "string" || answer.length > ANSWER_MAX)) return toolError(`answer must be text of at most ${ANSWER_MAX} characters.`);
        try {
          const jobId = getRun(runId)?.jobId;
          if (status === "ok" && !answer?.trim() && jobId && (await getJobOrRemoved(jobId))?.type === "ask") return toolError("answer is required: the whole result of the owner's request. Nothing was changed.");
          const { run, job } = await finishRun(runId, { status: status as "ok" | "failed", summary, ...(answer?.trim() ? { answer } : {}) }, `manager:${d.managerId}`);
          return toolOk(JSON.stringify({ run: run.id, status: run.status, job: job.id, jobStatus: job.status, nextDueAt: job.nextDueAt ?? null }));
        } catch (err) {
          return toolError(`job_report failed: ${err instanceof Error ? err.message : String(err)}. Nothing was changed.`);
        }
      },
    },
    {
      name: "job_list",
      description: "List the scheduled jobs of this project that are active or paused: id, agent, type, status, next run, runs used, last result.",
      inputSchema: { type: "object", properties: {} },
      async handler() {
        try {
          const { items } = await listJobs({ project: d.project ?? process.cwd(), limit: 200 });
          const live = items.filter((j) => j.status === "active" || j.status === "paused");
          return toolOk(JSON.stringify(live.map((j) => ({
            id: j.id, agent: j.agent, type: j.type, status: j.status, pauseReason: j.pauseReason ?? null, nextDueAt: j.nextDueAt ?? null,
            runs: isEndless(j) ? `${j.runs}` : `${j.runs}/${j.caps.maxRuns}`, expiresAt: j.expiresAt, lastResult: j.lastResult ?? null,
          }))));
        } catch (err) {
          return toolError(`job_list failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    },
  ];
}
