import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Directory holding node state (nodes.db, role file). Kept free of bun:sqlite so hooks can import it; nodes.db.ts keeps the same path. */
export const nodesDir = () => join(appDir(), "nodes");
