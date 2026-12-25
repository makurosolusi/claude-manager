import { words } from "../../lang/lang.ts";
import { GALLERY_WORDS, type GalleryWords } from "../bots/bot.picker.tsx";

/** The words of the Bot faces page; the gallery's English lives in the kit (it imports nothing from the app). */
export const FACES_SAY = words(
  {
    ...GALLERY_WORDS,
    description: "32 faces for your agents. Click one to copy its ref, then use it for an agent. This is a gallery of icons, not a list of agents: see Agents for those.",
    useRegion: "Use this face for an agent", agentFor: "Agent for", newAgent: "New agent…", openEditor: "Open editor",
    loadFailed: (why: string) => `Could not load your agents: ${why}`,
  },
  {
    useLabel: "Pakai untuk agent…", size: "Ukuran", preview: "Preview", pageTheme: "Tema halaman",
    themeName: { page: "halaman", light: "terang", dark: "gelap" }, theme: (name: GalleryWords["themeName"]["page"]) => `Tema ${name}`,
    copied: "Disalin", clickToCopy: "Klik sebuah bot untuk menyalin ref-nya.", colour: "Warna", ownColour: "Warna asli tiap bot", own: "Asli",
    description: "32 wajah untuk agent Anda. Klik satu untuk menyalin ref-nya, lalu pakai untuk agent. Ini galeri ikon, bukan list agent: lihat Agents untuk itu.",
    useRegion: "Pakai wajah ini untuk agent", agentFor: "Agent untuk", newAgent: "Agent baru…", openEditor: "Buka editor",
    loadFailed: (why) => `Agent Anda tidak bisa dimuat: ${why}`,
  },
);
