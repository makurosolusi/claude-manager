import { afterEach, expect, spyOn, test } from "bun:test";
import { dashboardCommand, dashboardHooks } from "../src/commands/dashboard.command.ts";
import { SUPERVISED_ENV } from "../src/service/service.units.ts";
import { useTempHome } from "./test.home.ts";
import { sigintHandlers, stopAddedSigint } from "./test.sigint.ts";

useTempHome();
const PORT = 58731; // test-only: not the dashboard defaults
const original = dashboardHooks.tccProbe;
afterEach(() => {
  dashboardHooks.tccProbe = original;
  delete process.env[SUPERVISED_ENV];
});

test("a supervised dashboard listens and answers while the Documents probe never resolves", async () => {
  process.env[SUPERVISED_ENV] = "1";
  let probed = 0;
  dashboardHooks.tccProbe = () => (probed++, new Promise(() => {})) as never;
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
    expect(probed).toBe(process.platform === "darwin" ? 1 : 0);
  } finally {
    stopAddedSigint(before);
    await running;
    log.mockRestore();
  }
}, 15000);
