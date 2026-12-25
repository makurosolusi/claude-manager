// T-1406: small pieces of Workspace that stayed English for an Indonesian reader.
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BrainHistory } from "../src/web/components/brain.history.tsx";
import { costText } from "../src/web/components/managers.cells.tsx";
import { PrivacyChip, PrivacySwitch, PrivacyToggle } from "../src/web/components/privacy.control.tsx";
import { JumpToLatest, ScrollPane } from "../src/web/components/scroll.pane.tsx";
import { SidePanel } from "../src/web/components/side.panel.tsx";
import { historyText } from "../src/web/lib/brain.model.ts";
import { privacyError } from "../src/web/lib/privacy.ts";

afterEach(() => setCurrentLang("en"));

const scroll = { atBottom: false, unseen: 3, ref: () => {}, onScroll() {}, onScrollEnd() {}, onUserScroll() {}, jump() {} } as unknown as Parameters<typeof ScrollPane>[0]["scroll"];
const all = () => renderToStaticMarkup(
  <>
    <BrainHistory items={[]} readOnly busy={null} onUndo={() => {}} />
    <ScrollPane scroll={scroll}>x</ScrollPane>
    <JumpToLatest onJump={() => {}} unseen={0} />
    <PrivacyChip on />
    <PrivacyToggle on={false} />
    <PrivacySwitch on={false} />
    <SidePanel open title="T" onClose={() => {}}>x</SidePanel>
    <p>{costText(0.68)}</p>
  </>,
);

test("they read in Indonesian", () => {
  setCurrentLang("id");
  const html = all();
  for (const said of ["Riwayat", "Belum ada perubahan yang tercatat.", "Ke pesan terbaru (3 baru)", 'title="Ke pesan terbaru (End)"', 'aria-label="Ke pesan terbaru"', "3 pesan baru", "Mode privasi", "Nyalakan mode privasi", 'aria-label="Tutup"', "perkiraan $0,68 hari ini"]) expect(html).toContain(said);
  for (const english of ["History", "Jump to latest", "new message", "Privacy mode", "Close", "today"]) expect(html).not.toContain(english);
});

test("a failed privacy switch and a history line read in the chosen language", () => {
  const failed = () => privacyError(new Error("Host is down."));
  const line = () => historyText({ ts: "t", source: "owner", ops: [], skipped: "no new messages" });
  expect(failed()).toBe("Couldn't change privacy mode. Host is down. Try again.");
  expect(line()).toBe("Owner edit skipped: no new messages");
  setCurrentLang("id");
  expect(failed()).toBe("Mode privasi tidak bisa diubah. Host is down. Coba lagi.");
  expect(line()).toBe("Suntingan Anda dilewati: no new messages");
});

test("the English wording is unchanged", () => {
  const html = all();
  for (const said of ["History", "No changes recorded yet.", "Jump to latest (3 new)", 'title="Jump to latest (End)"', "3 new messages", "Privacy mode", "Turn on privacy mode", 'aria-label="Close"', "est. $0.68 today"]) expect(html).toContain(said);
});
