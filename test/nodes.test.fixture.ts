import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodesDir } from "../src/nodes/nodes.db.ts";

/** Writes this temp home's role record (this machine becomes a node named `name`). */
export function writeRole(name: string, principal = "laptop") {
  mkdirSync(nodesDir(), { recursive: true });
  writeFileSync(join(nodesDir(), "role.json"), JSON.stringify({ role: "node", nodeName: name, protocol: 1, principals: [{ id: "p1", name: principal, addedAt: 1 }] }));
}
