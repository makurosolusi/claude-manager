import { describe, expect, test } from "bun:test";
import { Bot, BellRing, CalendarClock, Clapperboard, ClipboardList, FileText, Image, MessagesSquare, Rocket, Send, Shapes } from "lucide-react";
import { topicIcon } from "../src/web/lib/topic.icon.ts";

describe("topicIcon", () => {
  test("a request's name gives the picture of what it is about", () => {
    const cases = [
      ["Jadwal satu kalimat", CalendarClock], ["Ikon penanda", Shapes], ["Video di samping", Clapperboard], ["Gambar permintaan", Image], ["Kartu pengingat", BellRing],
      ["Pasang di mesin ini", Rocket], ["Bahas ulang", MessagesSquare], ["Prompt sesuai model", Bot], ["Balasan Telegram", Send], ["Schedule reminders", CalendarClock],
      ["Buka berkas /home/x/laporan.xlsx", FileText], ["Dokumennya", FileText], ["Open files", FileText], ["Rilis berkas", Rocket],
    ] as const;
    for (const [name, icon] of cases) expect({ name, icon: topicIcon(name) }).toEqual({ name, icon });
  });
  test("the words of a path are left out; a name that is only a path is the list", () => {
    expect(topicIcon("Buka /home/contoh/proyek/laporan-installer")).toBe(ClipboardList);
    expect(topicIcon("Buka C:\\proyek\\installer")).toBe(ClipboardList);
    expect(topicIcon("/home/contoh/install")).toBe(ClipboardList);
    expect(topicIcon("Pasang versi baru")).toBe(Rocket);
  });
  test("usual forms count: case, punctuation, '-nya' and a plural", () => {
    expect(topicIcon("JADWALNYA, lagi")).toBe(CalendarClock);
    expect(topicIcon("Fix the icons")).toBe(Shapes);
  });
  test("a word inside another is no match; nothing matching, or no name, is the list", () => {
    for (const name of ["Xyz abc", "happy videography", "", "   ", "x".repeat(5000)]) expect(topicIcon(name)).toBe(ClipboardList);
  });
});
