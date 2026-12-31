// The words of the floating Reminders window: its button's loading frame and the window itself.
import { words } from "../../lang/lang.ts";
import { couldnt, COULDNT } from "./error.copy.ts";

export const REMINDERS_FLOAT_SAY = words(
  {
    addIt: "add the reminder", setUp: "set up the repeating reminder", title: "Reminders", load: "load the reminders", loading: "Loading reminders…", all: "See all reminders", undo: "Undo",
    couldnt: (what: string, why: string) => couldnt(what, why),
  },
  {
    addIt: "menambah pengingat", setUp: "membuat pengingat berulang", title: "Reminders", load: "memuat pengingat", loading: "Memuat pengingat…", all: "Lihat semua pengingat", undo: "Batalkan",
    couldnt: (what, why) => COULDNT("id")(what, why),
  },
);
