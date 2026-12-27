import { describe, expect, test } from "bun:test";
import { Bot, BellRing, CalendarClock, Clapperboard, ClipboardList, Image, MessagesSquare, Rocket, Send, Shapes } from "lucide-react";
import { topicIcon } from "../src/web/lib/topic.icon.ts";

describe("topicIcon", () => {
  test("a request's name gives the picture of what it is about", () => {
    const cases = [
      ["Jadwal satu kalimat", CalendarClock], ["Ikon penanda", Shapes], ["Video di samping", Clapperboard], ["Gambar permintaan", Image], ["Kartu pengingat", BellRing],
      ["Pasang di mesin ini", Rocket], ["Bahas ulang", MessagesSquare], ["Prompt sesuai model", Bot], ["Balasan Telegram", Send], ["Schedule reminders", CalendarClock],
    ] as const;
    for (const [name, icon] of cases) expect({ name, icon: topicIcon(name) }).toEqual({ name, icon });
  });
  test("usual forms count: case, punctuation, '-nya' and a plural", () => {
    expect(topicIcon("JADWALNYA, lagi")).toBe(CalendarClock);
    expect(topicIcon("Fix the icons")).toBe(Shapes);
  });
  test("a word inside another is no match; nothing matching, or no name, is the list", () => {
    for (const name of ["Xyz abc", "happy videography", "", "   ", "x".repeat(5000)]) expect(topicIcon(name)).toBe(ClipboardList);
  });
});
