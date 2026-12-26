// Owner requests with data as rough as real use, for scripts/seed.demo.ts: attached and deleted pictures, a very long mistyped
// message, many merged messages and an unbroken path. All text is invented; the pictures are drawn here.
// Writes to the app dir in effect (CLAUDE_MANAGER_HOME), through the code the host itself uses.
import { deflateSync } from "node:zlib";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { putBlob, recordRows } from "../src/attachments/attachments.store.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";

const MANAGER_ID = "bbbbbbbb-0000-4000-8000-000000000001"; // invented
const BY = "manager:seed";
const HOUR = 3_600_000;
const WIDTH = 320;
const HEIGHT = 200;
type Rgb = [number, number, number];

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
  return out;
}

/** A small mock screen as a PNG: a top bar, a round avatar and a button on a plain background. */
function picture(background: Rgb, accent: Rgb): Buffer {
  const color = (x: number, y: number): Rgb => {
    if (y < 36) return accent;
    if ((x - 60) ** 2 + (y - 90) ** 2 < 30 ** 2) return [40, 40, 40];
    if (x >= 180 && x < 290 && y >= 140 && y < 176) return accent;
    return background;
  };
  const row = 1 + WIDTH * 3; // one filter byte (0 = none) per line
  const pixels = Buffer.alloc(row * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) pixels.set(color(x, y), y * row + 1 + x * 3);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits per channel, RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", new Uint8Array())]);
}

const PICTURES: [Rgb, Rgb][] = [[[235, 240, 250], [50, 100, 200]], [[250, 240, 230], [210, 110, 40]], [[232, 246, 236], [40, 140, 80]]];

const LONG_TEXT =
  "jadi gini ya aku tadi coba buka halaman pendaftaran dari hp yang lama trus pas isi nomor telpon tombol lanjutnya malah ilang ketutup keyboard, " +
  "udah aku coba scroll tetep ga bisa, akhirnya aku tutup dulu keyboardnya baru keliatan tapi isian yang tadi udah aku ketik jadi kosong lagi semua, " +
  "kan sebel ya kalo harus ngulang dari awal, trus satu lagi tulisan di bagian bawah itu kekecilan bgt aku sampe harus zoom, warnanya juga abu2 muda " +
  "jadi hampir ga kebaca kalo lagi di luar ruangan, tolong sekalian di cek yg di tablet juga soalnya kmrn temen bilang tampilannya berantakan, " +
  "kolomnya numpuk2 sama judulnya kepotong, jangan lupa yg versi gelap juga ya krn aku seringnya pake itu kalo malem";

const PATH_TEXT =
  "file hasil eksporny nyangkut di /home/contoh/proyek/portal-pendaftaran-pelanggan/keluaran/laporan-bulanan/cabang-timur/2026/desember/rekap_transaksi_dan_pengembalian_dana_semua_wilayah_versi_final_revisi_ketiga.xlsx tolong dicek";

/** One request: its title and his messages on it, oldest first, each with how many pictures came with it. */
interface Rough { title: string; messages: { text: string; pictures?: number; deleted?: number[] }[] }

const REQUESTS = {
  one: { title: "Tombol simpan tertutup di layar kecil", messages: [{ text: "[Gambar 1] ini tombolny ketutup, liat gambarnya", pictures: 1 }] },
  three: {
    title: "Samakan tampilan tiga halaman pengaturan",
    messages: [{ text: "[Gambar 1] [Gambar 2] [Gambar 3] tiga halaman ini beda2 semua, tolong samain", pictures: 3, deleted: [1] }],
  },
  long: { title: "Perbaiki halaman pendaftaran di ponsel", messages: [{ text: LONG_TEXT }] },
  merged: {
    title: "Rapikan laporan penjualan bulanan",
    messages: [
      { text: "laporan bulanannya berantakan, tolong rapiin" },
      { text: "oh iya totalnya juga salah, kurang yg cabang timur" },
      { text: "tanggalnya pake format indonesia aja" },
      { text: "[Gambar 1] maksudku kaya contoh ini", pictures: 1 },
      { text: "eh kolom diskon jangan diilangin ya" },
      { text: "trus bisa di unduh jadi excel ga" },
      { text: "satu lagi, urutin dari yg paling gede" },
    ],
  },
  path: { title: "Cek berkas ekspor yang tidak bisa dibuka", messages: [{ text: PATH_TEXT }] },
} satisfies Record<string, Rough>;

export type RoughName = keyof typeof REQUESTS;

/** Files the rough requests on the project at `cwd`; returns each one's task id. Meant for an empty app dir. */
export function seedRequests(cwd: string, now = Date.now()): Record<RoughName, number> {
  const db = openTasksDb();
  try {
    const project = projectKeyOf(cwd);
    let at = now - 30 * HOUR;
    const file = ([name, request]: [string, Rough]): [string, number] => {
      let task = 0;
      request.messages.forEach((m, i) => {
        const uuid = `seed-${name}-${i}`;
        at += HOUR;
        const { id } = capture(db, { managerId: MANAGER_ID, project, cwd, uuid, text: m.text, channel: "web" }, at);
        if (id === undefined) throw new Error(`seed.requests: message ${uuid} was not captured (already seeded?)`);
        const rows = PICTURES.slice(0, m.pictures ?? 0).map(([background, accent], idx) => {
          const bytes = picture(background, accent);
          const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
          putBlob(sha, bytes);
          return { uuid, idx, manager_id: MANAGER_ID, session_id: MANAGER_ID, kind: "user" as const, sha, mime: "image/png", name: null, bytes: bytes.length, by: "owner", at };
        });
        recordRows(rows);
        if (m.deleted) deleteImages(m.deleted.map((idx) => ({ uuid, idx })), { now: at });
        const filed = fileRows({ db, now: () => at }, task
          ? { ids: [id], action: "merge", into: task, by: BY }
          : { ids: [id], action: "task", title: request.title, force: true, by: BY });
        task = filed.task!.id;
      });
      return [name, task];
    };
    return Object.fromEntries(Object.entries(REQUESTS).map(file)) as Record<RoughName, number>;
  } finally {
    db.close();
  }
}
