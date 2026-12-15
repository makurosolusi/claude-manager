import { expect, test } from "bun:test";
import { inputRefusal } from "../src/server/managers.term.ts";

// The one input guard terminals and browsers share (amendment 3): read-only refuses all, this computer may, a paired
// device only with the existing terminalInput: "paired".

test("a read-only dashboard refuses input from everyone", () => {
  expect(inputRefusal(true, "loopback", () => "paired")).toMatch(/read-only/);
});

test("this computer may send input; a paired device only when terminalInput is paired", () => {
  expect(inputRefusal(false, "loopback", () => "loopback")).toBeNull();
  expect(inputRefusal(false, "dev-1", () => "loopback")).toMatch(/paired devices is off.*terminalInput/);
  expect(inputRefusal(false, "dev-1", () => "paired")).toBeNull();
});

test("the setting is read per call, so a change applies without a restart", () => {
  let mode: "loopback" | "paired" = "loopback";
  const read = () => mode;
  expect(inputRefusal(false, "dev-1", read)).not.toBeNull();
  mode = "paired";
  expect(inputRefusal(false, "dev-1", read)).toBeNull();
});
