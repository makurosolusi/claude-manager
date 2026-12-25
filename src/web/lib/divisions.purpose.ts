// The server sends the built-in purpose texts (Default division, templates) in English; the page shows them in the owner's language.
import { words } from "../../lang/lang.ts";

/** Keyed by built-in division or template id. The English side must equal the server's text: that is how an edited text is told apart. */
export const PURPOSE_SAY = words(
  {
    default: "The team of the plain manager. Add or remove agents like any division.",
    "software-delivery": "Plan, build, verify and ship software end to end.",
    frontend: "User interface work: components, styling, accessibility and their tests.",
    backend: "Services, data and APIs.",
    docs: "Documentation, guides and release notes.",
    "ops-release": "Builds, releases, repository upkeep and incident debugging.",
    security: "Security testing and defence under an owner-approved written scope.",
    rnd: "Explore options and prototype ideas.",
  },
  {
    default: "Tim milik manager biasa. Agent bisa ditambah atau dikeluarkan seperti di division lain.",
    "software-delivery": "Merencanakan, membangun, memeriksa, dan merilis software dari awal sampai akhir.",
    frontend: "Pekerjaan antarmuka: komponen, gaya, aksesibilitas, beserta tesnya.",
    backend: "Service, data, dan API.",
    docs: "Dokumentasi, panduan, dan catatan rilis.",
    "ops-release": "Build, rilis, perawatan repository, dan debugging insiden.",
    security: "Uji dan pertahanan keamanan dalam scope tertulis yang disetujui pemilik.",
    rnd: "Menjajaki pilihan dan membuat prototipe ide.",
  },
);

/** The purpose to show: a built-in text in the owner's language, any other (the owner's own, or an edited one) as written. */
export function purposeText({ id, template, purpose }: { id: string; template?: string | null; purpose: string }): string {
  const key = (template ?? id) as keyof ReturnType<typeof PURPOSE_SAY>;
  return purpose && purpose === PURPOSE_SAY("en")[key] ? PURPOSE_SAY()[key] : purpose;
}
