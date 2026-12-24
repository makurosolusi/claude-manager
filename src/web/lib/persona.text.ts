// The preset roles' display texts in the interface's language. The English ones live in src/roles/roles.persona.ts; display only.
import { words } from "../../lang/lang.ts";
import { PERSONAS, type Persona } from "../../roles/roles.persona.ts";

type Texts = Record<string, { title: string; tagline: string }>;

const EN: Texts = Object.fromEntries(Object.entries(PERSONAS).map(([role, p]) => [role, { title: p.title, tagline: p.tagline }]));

const SAY = words<Texts>(EN, {
  manager: { title: "sang Dirigen", tagline: "Melihat seluruh papan dan memberi tiap bot satu tugas yang jelas." },
  architect: { title: "sang Perencana", tagline: "Menggambar peta sebelum ada yang menggali." },
  researcher: { title: "sang Pengintai", tagline: "Menemukan jawabannya dan menunjukkan sumbernya." },
  coder: { title: "sang Pembangun", tagline: "Mengirim perubahan terkecil yang jalan, lengkap dengan tes." },
  reviewer: { title: "sang Pemeriksa", tagline: "Membaca tulisan orang lain dan menemukan yang bakal rusak." },
  writer: { title: "sang Juru Tulis", tagline: "Membuatnya jelas, singkat, dan benar." },
  steward: { title: "sang Penjaga", tagline: "Mengubah konfigurasi persis seperti permintaan Anda, dengan cadangan." },
  releaser: { title: "sang Peluncur", tagline: "Baru meluncur kalau semua pintu sudah hijau." },
  tester: { title: "sang Penguji", tagline: "Mencobanya seperti pengguna dan mengunci tiap bug jadi tes." },
  debugger: { title: "sang Detektif", tagline: "Tidak menyebutnya beres sebelum penyebabnya terbukti." },
  seo: { title: "sang Pengoptimal", tagline: "Memperbaiki yang dilihat mesin pencari dan menunjukkan cek yang membuktikannya." },
});

/** `persona`'s title and motto in the current language; its own texts for an agent that is not a preset role. */
export function personaText(role: string, persona: Pick<Persona, "title" | "tagline">): { title: string; tagline: string } {
  const original = PERSONAS[role];
  // A custom agent may carry a preset's name; its persona is the generic one and keeps its own texts.
  return original && original.title === persona.title ? SAY()[role] ?? persona : persona;
}
