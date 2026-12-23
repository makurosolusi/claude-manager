import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Warning } from "../src/host/health.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { HostHealthStrip } from "../src/web/components/managers.host.health.tsx";
import { reasonOf } from "../src/web/lib/managers.reason.ts";

afterEach(() => setCurrentLang("en"));

const crashed: Warning = { code: "crashed", severity: "error", message: "Claude stopped unexpectedly.", primaryAction: { label: "Resume", verb: "resume", args: {} } };
const status = { key: "idle", tone: "muted", reason: "" } as unknown as Parameters<typeof reasonOf>[0];

test("a host warning is drawn in the page's language, in the strip and in the managers list", () => {
  const strip = () => renderToStaticMarkup(<HostHealthStrip warnings={[crashed]} canWrite onDismiss={() => {}} />);
  expect(strip()).toContain("Claude stopped unexpectedly.");
  expect(reasonOf(status, crashed)).toMatchObject({ text: "Claude stopped unexpectedly.", action: { label: "Resume" } });
  setCurrentLang("id");
  expect(strip()).toContain("Claude berhenti tiba-tiba.");
  expect(strip()).toContain("Tutup");
  expect(reasonOf(status, crashed)).toMatchObject({ text: "Claude berhenti tiba-tiba.", action: { label: "Lanjutkan" } });
});
