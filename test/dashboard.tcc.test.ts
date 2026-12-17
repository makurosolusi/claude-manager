import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { dashboardCommand } from "../src/commands/dashboard.command.ts";
import { SUPERVISED_ENV } from "../src/service/service.units.ts";
import { useTempHome } from "./test.home.ts";
import { sigintHandlers, stopAddedSigint } from "./test.sigint.ts";

useTempHome();
const PORT = 58731; // test-only: not the dashboard defaults

test("a supervised dashboard listens and answers without probing a privacy-protected folder (layer A)", async () => {
  process.env[SUPERVISED_ENV] = "1";
  const before = sigintHandlers();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const running = dashboardCommand.run(["--port", String(PORT), "--host", "127.0.0.1"]);
  try {
    let status = 0;
    for (let i = 0; i < 50 && !status; i++) {
      status = await fetch(`http://127.0.0.1:${PORT}/api/meta`).then((r) => r.status, () => 0);
      if (!status) await Bun.sleep(100);
    }
    expect(status).toBe(200);
    expect(existsSync(join(appDir(), "run", "service.tcc.json"))).toBe(false); // no ~/Documents probe was recorded
  } finally {
    stopAddedSigint(before);
    await running;
    log.mockRestore();
    delete process.env[SUPERVISED_ENV];
  }
}, 15000);
