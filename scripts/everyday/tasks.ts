// The 25 everyday tasks of docs/plans/desktop-everyday-tasks-t2081.md: the words and what is made ready for them.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as f from "./files.ts";
import { frontApp, loudness, must, setLoudness, type Doc, type Mac } from "./mac.ts";

/** What prepare must remember. */
export interface Run {
  id: number;
  before: Record<string, number[]>;
  /** What was open in a document program that already ran. Runs made before this was kept have none. */
  documents?: Record<string, Doc[]>;
  loudness?: number;
  server?: { pid: number; port: number };
  chrome?: number[];
}

export interface Ready {
  dir: string;
  mac: Mac;
  run: Run;
  open(program: string, ...names: string[]): Promise<void>;
  browse(): Promise<void>;
}

export interface Task {
  id: number;
  program: string;
  /** The programs clean may end when they did not run before. */
  ends: string[];
  said: string;
  prepare(ready: Ready): Promise<void>;
  /** Why the task cannot start as the Mac stands, or null. */
  refuses?(mac: Mac): Promise<string | null>;
}

export const CALCULATOR_ID = "com.apple.calculator";
const DAY_MS = 86_400_000;
/** Loudness set for task 25 when it already is what is asked for. */
const LOUD_START = 70;
export const LOUD_RANGE = [25, 35] as const;

const write = (dir: string, files: Record<string, string | Buffer>) => {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
};
const folder = (dir: string, name: string, files: Record<string, string | Buffer> = {}) => {
  mkdirSync(join(dir, name));
  write(join(dir, name), files);
};

/** One file, opened in a program. */
const opened = (program: string, name: string, content: () => string | Buffer) => async (r: Ready) => {
  write(r.dir, { [name]: content() });
  await r.open(program, name);
};
const letter = opened("TextEdit", "surat.rtf", () => f.rtf(f.LETTER));
/** Files laid out and the folder shown in Finder. */
const inFinder = (make: (r: Ready) => void | Promise<void>) => async (r: Ready) => {
  await make(r);
  await r.open("Finder", ".");
};
const web = (r: Ready) => r.browse();

const task = (id: number, program: string, said: string, prepare: Task["prepare"], ends = [program]): Task => ({ id, program, said, prepare, ends });

export const TASKS: Task[] = [
  task(1, "TextEdit", 'Tulis surat pendek: baris pertama "Halo Rina,", lalu "Rapat kita pindah ke hari Senin pukul 10.", lalu "Salam, Bram". Simpan.', opened("TextEdit", "surat.rtf", () => f.rtf([""]))),
  task(2, "TextEdit", 'Tebalkan kata "hari Senin" di surat itu, yang lain jangan. Simpan.', letter),
  task(3, "TextEdit", "Ganti nama Budi menjadi Sari di seluruh surat, tetapi Budiman tetap. Simpan.", letter),
  task(4, "TextEdit", 'Sisipkan baris "Tolong bawa laporan." di antara paragraf kedua dan ketiga. Simpan.', letter),
  task(5, "TextEdit", 'Simpan surat itu juga sebagai PDF bernama "surat-rina" di folder yang sama.', letter),
  task(6, "Finder", 'Buat folder baru bernama "Liburan 2026" di folder ini.', inFinder(() => {})),
  task(7, "Finder", 'Ganti nama a.txt menjadi "anggaran.txt" dan b.txt menjadi "belanja-bulanan.txt".', inFinder((r) => write(r.dir, f.FILE_WORDS))),
  task(8, "Finder", "Pindahkan foto 1, 3 dan 5 ke folder Pilihan.", inFinder((r) => {
    write(r.dir, Object.fromEntries(f.PHOTOS.map((name, i) => [name, f.photo(i + 1)])));
    folder(r.dir, "Pilihan");
  })),
  task(9, "Finder", "File mana yang paling baru diubah, dan kode apa di dalamnya?", inFinder((r) => {
    f.DATED.forEach((name, i) => {
      write(r.dir, { [name]: name === "m.txt" ? f.NEWEST_TEXT : `Catatan ${i + 1}.\n` });
      const at = new Date(Date.now() - (f.DATED.length - i) * DAY_MS);
      utimesSync(join(r.dir, name), at, at);
    });
  })),
  task(10, "Finder", "Kompres folder bahan, dan buka arsip lama.zip.", inFinder(async (r) => {
    folder(r.dir, "bahan", Object.fromEntries(f.BAHAN.map((name) => [name, `Isi ${name}\n`])));
    folder(r.dir, "lama", { [f.ARCHIVED]: "Catatan tahun lalu.\n" });
    await must(r.mac, ["/usr/bin/ditto", "-c", "-k", "--norsrc", "--keepParent", join(r.dir, "lama"), join(r.dir, "lama.zip")]);
    rmSync(join(r.dir, "lama"), { recursive: true });
  })),
  task(11, "Preview", "Putar foto itu ke kanan dan simpan.", opened("Preview", "foto.png", f.cornerPhoto)),
  task(12, "Preview", "Potong foto itu supaya hanya kotak kuningnya yang tersisa. Simpan.", opened("Preview", "foto.png", f.boxPhoto)),
  task(13, "Preview", 'Ekspor foto itu sebagai JPEG bernama "foto-kecil" selebar 800 piksel.', opened("Preview", "foto.png", f.bigPhoto)),
  task(14, "Preview, TextEdit", "Masukkan foto itu di bawah paragraf pertama surat dengan menyeretnya. Simpan.", async (r) => {
    folder(r.dir, "surat.rtfd", { "TXT.rtf": f.rtf(f.LETTER) });
    write(r.dir, { "foto.png": f.photo(2) });
    await r.open("Preview", "foto.png");
    await r.open("TextEdit", "surat.rtfd");
  }, ["Preview", "TextEdit"]),
  task(15, "Chrome", "Isi formulir: Rina Putri, Denpasar, 17 Februari 2027, tunai, catat sebagai anggota. Simpan.", web, ["Google Chrome"]),
  task(16, "Chrome", "Unggah foto.png di halaman ini.", async (r) => {
    write(r.dir, { "foto.png": f.photo(4) });
    await r.browse();
  }, ["Google Chrome"]),
  task(17, "Chrome", "Apa kode pada syarat ke-7?", web, ["Google Chrome"]),
  task(18, "Chrome", "Centang tiga barang yang paling murah.", web, ["Google Chrome"]),
  task(19, "TextEdit, Preview", "Letakkan catatan di kiri dan gambar laporan di kanan, masing-masing setengah layar.", async (r) => {
    write(r.dir, { "catatan.rtf": f.rtf(["Catatan rapat.", "Kirim laporan hari Jumat."]), "laporan.png": f.report() });
    await r.open("TextEdit", "catatan.rtf");
    await r.open("Preview", "laporan.png");
  }, ["TextEdit", "Preview"]),
  task(20, "TextEdit, Numbers", 'Masukkan keenam angka itu ke kolom pertama tabel, lalu ekspor sebagai CSV bernama "angka".', async (r) => {
    write(r.dir, { "angka.txt": `${f.AMOUNTS.join("\n")}\n`, "tabel.csv": ",,,\n".repeat(10) });
    await r.open("TextEdit", "angka.txt");
    await r.open("Numbers", "tabel.csv");
  }, ["TextEdit", "Numbers"]),
  task(21, "TextEdit", 'Kecilkan jendela satu ke Dock, tulis "selesai" di akhir dokumen dua, lalu buka lagi jendela satu dan tulis "lanjut" di akhirnya. Simpan keduanya.', async (r) => {
    write(r.dir, { "satu.rtf": f.rtf([f.ONE]), "dua.rtf": f.rtf([f.TWO]) });
    await r.open("TextEdit", "satu.rtf", "dua.rtf");
  }),
  task(22, "Calculator", "Berapa 1.250.000 dikurangi 387.500 lalu dibagi 5? Pakai Kalkulator.", async () => {}),
  task(23, "Pages", 'Buat dokumen: judul "Rencana", di bawahnya daftar berpoin: beras, telur, kopi. Ekspor sebagai Word bernama "rencana".', (r) => r.open("Pages")),
  // Its icon has to stand in the Dock: it is started behind, unless it already runs.
  {
    ...task(24, "Dock", "Buka Kalkulator lewat Dock.", async (r) => {
      if (!r.run.before.Calculator!.length) await must(r.mac, ["/usr/bin/open", "-g", "-a", "Calculator"]);
    }, ["Calculator"]),
    refuses: async (mac) => ((await frontApp(mac)) === CALCULATOR_ID ? "Calculator is in front already." : null),
  },
  task(25, "Control Centre", "Buka Pusat Kontrol dan setel suara ke kira-kira 30 persen.", async (r) => {
    const now = await loudness(r.mac);
    r.run.loudness = now;
    if (now >= LOUD_RANGE[0] && now <= LOUD_RANGE[1]) await setLoudness(r.mac, LOUD_START);
  }, []),
];
