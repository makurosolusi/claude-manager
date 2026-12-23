# 08 · Kecepatan dan susunan kode

Bagian ini untuk mesin di baliknya. Bapak tidak perlu membacanya untuk memutuskan; yang akan terasa adalah halaman yang tetap ringan walau chatnya panjang.

**Cara baca:** Nilai 1 sampai 5 (5 = paling terasa). Kerja: **S** di bawah 1 jam, **M** 1 sampai 3 jam, **L** lebih, dihitung sebagai waktu kerja saya.

**Belum diukur.** Dampaknya dibaca dari kode. Karena itu langkah pertama adalah mengukur (K1), supaya kita tahu mana yang benar-benar terasa.

## Kecepatan

| No | Ide | Masalahnya | Nilai | Kerja |
|---|---|---|---|---|
| K1 | **Ukur dulu**: chat berisi 500 pesan, waktu tampil, waktu buka, dan jumlah permintaan saat diam | Belum ada angka patokan | 5 | S |
| K2 | Tulisan yang mengalir digabung per bingkai gambar | Setiap potongan kecil menggambar ulang seluruh chat | 5 | S |
| K3 | Jawaban yang sudah selesai digambar sekali saja | Chat makin panjang, makin berat | 5 | M |
| K4 | Satu permintaan data untuk semua jadwal | 48 dari 160 permintaan per menit hanya untuk jadwal | 4 | S |
| K5 | Satu daftar manager dipakai bersama | Halaman menanyakan hal yang sama dua kali | 3 | S |
| K6 | Kotak masuk diberi tahu, bukan bertanya tiap 5 detik | Baterai dan jaringan | 3 | S |
| K7 | Pesan dicari lewat nomornya, bukan disisir satu per satu | Berat di chat panjang | 3 | S |
| K8 | Hanya memuat kode halaman ini saat dibuka | 31 halaman dimuat sekaligus. Cek dulu kemampuan Bun yang terbaru | 3 | M |
| K9 | Sidebar dihitung ulang hanya saat datanya berubah | Dihitung setiap gambar ulang | 2 | S |
| K10 | Batas kecepatan dijaga tes otomatis setelah K1 | Supaya tidak melambat lagi diam-diam | 4 | S |

## Susunan kode

| No | Ide | Kenapa | Nilai | Kerja |
|---|---|---|---|---|
| K11 | Satu modul untuk "sedang jalan", "terbuka", dan "butuh Bapak" (sama dengan B20) | Lima aturan berbeda di lima file | 5 | M |
| K12 | Satu komponen jawaban untuk pesan lama dan baru | Perbaikan bisa berlaku di satu sisi saja | 4 | M |
| K13 | Pecah `workspace.active.tsx` menjadi data, isi chat, dan kotak pesan | Setiap perubahan chat menyentuh satu file padat | 4 | M |
| K14 | Pecah panel proyek dan kotak pesan | Terlalu banyak keadaan dalam satu file | 3 | M |
| K15 | Satu cara mengingat "sudah ditutup" | Ada tiga cara; sebagian kartu kembali, sebagian tidak | 2 | S |
| K16 | Pensiunkan halaman chat manager yang kedua | Dua layar chat, setiap perbaikan dua kali. Risikonya tinggi, paling akhir | 3 | L |

## Tempatnya di kode

- K2, K3: `src/web/components/manager.session.state.tsx:82`, `workspace.message.tsx:18`, `workspace.chat.tsx:158-225`
- K4: `src/web/lib/workspace.floats.use.ts:75-83`
- K5: `src/web/lib/workspace.use.ts:56`, `managers.list.store.ts:36`
- K6: `src/web/lib/use.managers.ts:10,60`
- K8: `src/web/app.routes.tsx`
- K11: `src/board/board.build.ts:26`, `src/board/journey.build.ts:61`, `src/web/lib/workspace.sidebar.model.ts:67`, `workspace.turn.ts:83`, `tasks.signals.ts:46`
- K15: `src/web/lib/workspace.journey.ts:41`, `overview.suggest.ts:76`, `workspace.suggest.ts:65`

## Urutan yang saya sarankan

K1, K4, K2, lalu K11 bersama B20. K12 sebelum K3. K16 hanya kalau semua yang lain sudah tenang.
