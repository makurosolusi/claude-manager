import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { toolsModule } from "../src/server/tools.api.ts";
import { writeVersion } from "../src/toolbox/store.write.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import type { ToolRow } from "../src/tools/tools.types.ts";
import { useTempHome } from "./test.home.ts";
import { manifestOf, projectDir } from "./toolbox.fixture.ts";

const home = useTempHome();

test("the page gets a purpose without invisible or right-to-left characters, as the card does", async () => {
  const project = toolProject(projectDir(home.home));
  recordHistory("say-it", (announce) => writeVersion({
    manifest: { ...manifestOf("say-it"), purpose: { en: "‮Says​ words", id: "Meng​ucapkan" } },
    files: { "main.ts": "console.log(1);\n" }, cases: [{ args: [], exit: 0, stdout: ["1"] }],
    by: { agentType: "toolsmith", managerId: "m1", agentId: "smith", device: "d" }, project, why: "seen twice",
  }, announce));
  const res = await toolsModule.read(openDb(join(home.app, "data.db")), new URL("http://localhost/api/tools"))!;
  const row = ((await res.json()) as ToolRow[]).find((r) => r.name === "say-it")!;
  expect(row.does).toEqual({ en: "Says words", id: "Mengucapkan" });
});
