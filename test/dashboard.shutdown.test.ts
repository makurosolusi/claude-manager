import { expect, spyOn, test } from "bun:test";
import { loginView, resetLogin, startLogin } from "../src/claude/claude.auth.login.ts";
import { dashboardCommand } from "../src/commands/dashboard.command.ts";
import { useTempHome } from "./test.home.ts";
import { sigintHandlers, stopAddedSigint } from "./test.sigint.ts";

useTempHome();
const PORT = 58732; // test-only: not the dashboard defaults

test("dashboard shutdown ends a waiting `claude auth login`", async () => {
  resetLogin();
  let kills = 0;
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
    startLogin({ bin: "claude", env: {}, spawn: () => ({ stdout: null, exited: new Promise<number>(() => {}), kill: () => void kills++ }) });
    expect(loginView().state).toBe("waiting");
  } finally {
    stopAddedSigint(before);
    await running;
    log.mockRestore();
  }
  expect(kills).toBe(1);
  expect(loginView().state).toBe("cancelled");
}, 15000);
