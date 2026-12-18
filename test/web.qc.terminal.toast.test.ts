import { describe, expect, test } from "bun:test";
import { toastBoxClass } from "../src/web/components/toaster.tsx";

// T-394 QC: the toasts of the terminal area ("kasuari suggests…", "Copied") sat over the suggestion chip's Run/Copy/x buttons.
describe("toast placement", () => {
  test("a panel toast sits bottom-right in place and only its own buttons take clicks", () => {
    const c = toastBoxClass(false, "panel");
    expect(c).toContain("pointer-events-none");
    expect(c).toContain("[&_button]:pointer-events-auto");
    expect(c).toContain("absolute");
    expect(c).toContain("bottom-3");
    expect(c).not.toContain("top-");
  });
  test("a stack toast keeps taking clicks", () => {
    expect(toastBoxClass(false, undefined)).toContain("pointer-events-auto");
  });
});
