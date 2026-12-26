import { words } from "../../lang/lang.ts";
import { couldnt, COULDNT } from "./error.copy.ts";
import { GALLERY_WORDS, type GalleryWords } from "../bots/bot.picker.tsx";

/** The words of the Bot faces page; the gallery's English lives in the kit (it imports nothing from the app). */
export const FACES_SAY = words(
  {
    ...GALLERY_WORDS,
    description: "33 faces for your agents. Pick one to use it or copy its name. This is a gallery of icons, not a list of agents: see Agents for those.",
    menu: (face: string) => `Face ${face}`, useFor: "Use for…", newAgent: "New agent…", copyName: "Copy its name", wears: "wears it now",
    loading: "Loading your agents…", tryAgain: "Try again", external: "Agents from files or plugins keep their own face.",
    loadFailed: (why: string) => `Could not load your agents: ${why}`,
    wearing: (agent: string, face: string) => `${agent} now wears ${face}.`, undo: "Undo", copiedName: (name: string) => `Copied ${name}.`,
    saveFailed: (agent: string, why: string) => couldnt(`change the face of ${agent}`, why),
    undoFailed: (agent: string, why: string) => couldnt(`undo the change to ${agent}`, why),
    copyFailed: (why: string) => couldnt("copy the name", why),
  },
  {
    useLabel: "Pakai untuk agent…", size: "Ukuran", preview: "Preview", pageTheme: "Tema halaman",
    themeName: { page: "halaman", light: "terang", dark: "gelap" }, theme: (name: GalleryWords["themeName"]["page"]) => `Tema ${name}`,
    copied: "Disalin", clickToCopy: "Klik sebuah bot untuk menyalin ref-nya.", colour: "Warna", ownColour: "Warna asli tiap bot", own: "Asli",
    description: "33 wajah untuk agent Anda. Pilih satu untuk memakainya atau menyalin namanya. Ini galeri ikon, bukan list agent: lihat Agents untuk itu.",
    menu: (face) => `Wajah ${face}`, useFor: "Pakai untuk…", newAgent: "Agent baru…", copyName: "Salin namanya", wears: "dipakai sekarang",
    loading: "Memuat agent Anda…", tryAgain: "Coba lagi", external: "Agent dari file atau plugin tetap memakai wajahnya sendiri.",
    loadFailed: (why) => `Agent Anda tidak bisa dimuat: ${why}`,
    wearing: (agent, face) => `${agent} sekarang memakai wajah ${face}.`, undo: "Batalkan", copiedName: (name) => `${name} disalin.`,
    saveFailed: (agent, why) => COULDNT("id")(`mengganti wajah ${agent}`, why),
    undoFailed: (agent, why) => COULDNT("id")(`membatalkan perubahan pada ${agent}`, why),
    copyFailed: (why) => COULDNT("id")("menyalin namanya", why),
  },
);
