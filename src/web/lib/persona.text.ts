// The preset roles' display texts in the interface's language. The English ones live in src/roles/roles.persona.ts; display only.
import { words } from "../../lang/lang.ts";
import { PERSONAS, type Persona } from "../../roles/roles.persona.ts";

type Text = Pick<Persona, "title" | "tagline"> & { goodFor: readonly string[] };
type Texts = Record<string, Text>;

const EN: Texts = Object.fromEntries(Object.entries(PERSONAS).map(([role, { title, tagline, goodFor }]) => [role, { title, tagline, goodFor }]));

const SAY = words<Texts>(EN, {
  manager: {
    title: "sang Dirigen", tagline: "Melihat seluruh board dan memberi tiap bot satu tugas yang jelas.",
    goodFor: ["Membagi tugas besar ke beberapa bot", "Memeriksa hasil sebelum Anda mendengarnya", "Menjaga rencana tetap di jalur"],
  },
  architect: {
    title: "sang Perencana", tagline: "Menggambar peta sebelum ada yang menggali.",
    goodFor: ["Pertanyaan desain dan untung-ruginya", "Membagi kerja jadi langkah yang aman", "Meninjau rencana sebelum kode ditulis"],
  },
  researcher: {
    title: "sang Pengintai", tagline: "Menemukan jawabannya dan menunjukkan sumbernya.",
    goodFor: ["Membaca kode untuk menjawab pertanyaan", "Membandingkan pustaka dan pendekatan", "Memeriksa isi dokumentasi yang sebenarnya"],
  },
  coder: {
    title: "sang Pembangun", tagline: "Mengirim perubahan terkecil yang jalan, lengkap dengan tes.",
    goodFor: ["Mengerjakan tugas yang sudah jelas", "Memperbaiki bug yang penyebabnya diketahui", "Menambah tes untuk perilaku baru"],
  },
  reviewer: {
    title: "sang Pemeriksa", tagline: "Membaca tulisan orang lain dan menemukan yang bakal rusak.",
    goodFor: ["Meninjau diff sebelum digabung", "Menemukan bug, risiko, dan tes yang kurang", "Pendapat kedua untuk perubahan berisiko"],
  },
  writer: {
    title: "sang Juru Tulis", tagline: "Membuatnya jelas, singkat, dan benar.",
    goodFor: ["README, changelog, dan catatan rilis", "Dokumentasi yang cocok dengan kerja kodenya", "Menulis ulang teks agar mudah diikuti"],
  },
  steward: {
    title: "sang Penjaga", tagline: "Mengubah konfigurasi persis seperti permintaan Anda, dengan backup.",
    goodFor: ["Mengubah CLAUDE.md dan file ingatan", "Perubahan pengaturan yang perlu backup", "Menjaga aturan pemilik tetap selaras"],
  },
  releaser: {
    title: "sang Peluncur", tagline: "Baru meluncur kalau semua pintu sudah hijau.",
    goodFor: ["Memberi tag dan menerbitkan rilis", "Menjalankan checklist prarilis", "Menulis rencana pembatalan rilis"],
  },
  tester: {
    title: "sang Penguji", tagline: "Mencobanya seperti pengguna dan mengunci tiap bug jadi tes.",
    goodFor: ["Mencoba fitur dari ujung ke ujung", "Mengubah laporan bug jadi tes yang gagal", "Memeriksa kasus tepi dan regresi"],
  },
  debugger: {
    title: "sang Detektif", tagline: "Tidak menyebutnya beres sebelum penyebabnya terbukti.",
    goodFor: ["Bug yang belum bisa dijelaskan siapa pun", "Kegagalan yang hanya kadang terjadi", "Membuktikan akar masalah sebelum diperbaiki"],
  },
  seo: {
    title: "sang Pengoptimal", tagline: "Memperbaiki yang dilihat mesin pencari dan menunjukkan cek yang membuktikannya.",
    goodFor: ["Mengaudit metadata, sitemap, dan data terstruktur", "Masalah Core Web Vitals dan rendering", "Preview media sosial dan halaman internasional"],
  },
  toolsmith: {
    title: "sang Pembuat Tool", tagline: "Mengubah kerjaan yang diulang menjadi tool yang bisa dijalankan setiap agen.",
    goodFor: ["Membuat tool bersama untuk kerjaan berulang", "Memperbaiki tool yang hampir pas", "Menulis kasus uji sebuah tool"],
  },
  critic: {
    title: "sang Pengkritik", tagline: "Melihat hasilnya seperti Anda akan melihatnya, sebelum Anda melihat.",
    goodFor: ["Menilai layar baru sebelum Anda melihatnya", "Mencocokkan laporan atau dokumen dengan permintaan Anda", "Menemukan yang bakal Anda kembalikan dari sebuah rencana"],
  },
});

/** `persona`'s title, motto and strengths in the current language; its own texts for an agent that is not a preset role. */
export function personaText(role: string, persona: Text): Text {
  // A custom agent may carry a preset's name; its persona is the generic one and keeps its own texts.
  return PERSONAS[role]?.title === persona.title ? SAY()[role]! : persona;
}
