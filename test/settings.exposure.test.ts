import { expect, test } from "bun:test";
import { exposureWarning } from "../src/web/lib/settings.exposure.ts";

test("a bind that is not loopback, or an allowed host or origin that is added, needs a confirm", () => {
  expect(exposureWarning("dashboardHost", { value: "0.0.0.0" }, "127.0.0.1")).toContain("every network interface");
  expect(exposureWarning("dashboardHost", { value: "::" }, "127.0.0.1")).toContain("every network interface");
  expect(exposureWarning("dashboardHost", { value: "192.168.1.5" }, "127.0.0.1")).toContain("192.168.1.5");
  expect(exposureWarning("allowedHosts", { value: ["a.example", "b.example"] }, ["a.example"])).toContain("b.example");
  expect(exposureWarning("terminalInput", { value: "paired" }, "loopback")).toContain("Paired devices");
  expect(exposureWarning("terminalInput", { value: "loopback" }, "paired")).toBeNull();
  expect(exposureWarning("allowedOrigins", { value: ["https://x"] }, [])).toContain("https://x");
});

test("narrowing, loopback, resetting and other keys need no confirm", () => {
  expect(exposureWarning("dashboardHost", { value: "localhost" }, "0.0.0.0")).toBeNull();
  expect(exposureWarning("dashboardHost", { value: "127.0.0.1" }, "0.0.0.0")).toBeNull();
  expect(exposureWarning("dashboardHost", { reset: true }, "0.0.0.0")).toBeNull();
  expect(exposureWarning("allowedHosts", { value: ["a"] }, ["a", "b"])).toBeNull();
  expect(exposureWarning("dashboardPort", { value: 9 }, 5757)).toBeNull();
});
