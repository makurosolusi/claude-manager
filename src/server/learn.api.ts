import { learningStats } from "../learn/learn.metrics.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";

// GET /api/learning: the Overview's Learning card (T-510 task D). Counts only (no note, lesson or message text, no path), read
// straight from the files, so it works while the host is down. Read-only.

export const LEARNING_PATH = "/api/learning";
const clean = (p: string) => p.replace(/\/+$/, "") || "/";

export const learningModule: ApiModule = {
  matches: (p) => clean(p) === LEARNING_PATH,
  isWrite: () => false,
  read: () => {
    try {
      return Response.json(learningStats(new Date()));
    } catch (err) {
      return errorResponse(err, `GET ${LEARNING_PATH}`);
    }
  },
  write: async () => fail(STATUS.notFound, "Learning is read-only."),
};
