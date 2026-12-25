// T-1406: small pieces of Workspace that stayed English for an Indonesian reader.
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BrainHistory } from "../src/web/components/brain.history.tsx";
import { costText } from "../src/web/components/managers.cells.tsx";
import { PrivacyChip, PrivacyToggle } from "../src/web/components/privacy.control.tsx";
import { JumpToLatest, ScrollPane } from "../src/web/components/scroll.pane.tsx";
import { SidePanel } from "../src/web/components/side.panel.tsx";

afterEach(() => setCurrentLang("en"));

const scroll = { atBottom: false, unseen: 3, ref: () => {}, onScroll() {}, onScrollEnd() {}, onUserScroll() {}, jump() {} } as unknown as Parameters<typeof ScrollPane>[0]["scroll"];
const all = () => renderToStaticMarkup(
  <>
    <BrainHistory items={[]} readOnly busy={null} onUndo={() => {}} />
    <ScrollPane scroll={scroll}>x</ScrollPane>
    <JumpToLatest onJump={() => {}} unseen={0} />
    <PrivacyChip on />
    <PrivacyToggle on={false} />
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

test("the English wording is unchanged", () => {
  const html = all();
  for (const said of ["History", "No changes recorded yet.", "Jump to latest (3 new)", 'title="Jump to latest (End)"', "3 new messages", "Privacy mode", "Turn on privacy mode", 'aria-label="Close"', "est. $0.68 today"]) expect(html).toContain(said);
});
