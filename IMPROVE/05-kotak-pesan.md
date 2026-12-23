# 05 · Kotak pesan

**Cara baca:** Nilai 1 sampai 5 (5 = paling terasa). Kerja: **S** di bawah 1 jam, **M** 1 sampai 3 jam, **L** lebih, dihitung sebagai waktu kerja saya.

## Yang terlihat sekarang

- Di sekitar kotak ada sembilan tombol: +, kamera, Manager, Default model, Bypass, Voice replies, Question only, percakapan, mikrofon.
- Tiga "pintu ketik" tidak saling kenal: `@README` menjawab "Nobody by that name", padahal menu + menawarkan "Mention a project file".
- `#fb` tanpa laporan tidak menampilkan apa pun. `/` di chat yang berhenti hanya berisi satu baris.
- Tombol suara tanpa kunci berubah menjadi peringatan tentang "speech key" dan tiga perusahaan.

## Ide: lebih sedikit tombol

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| E1 | Tinggal empat: **+**, kamera, mikrofon, **Kirim**. Sisanya di satu tombol "Pilihan" yang menulis keadaannya: "Opus · Jangan tanya" | Dari sembilan menjadi lima | 5 | M |
| E2 | Tiga tombol suara menjadi satu; pilihannya muncul setelah ditekan lama atau dibuka | Tidak menebak bedanya | 4 | S |
| E3 | Suara yang belum diatur menulis "Suara belum siap. Atur (2 menit)", dan hanya satu tombol | Bukan jalan buntu berbahasa teknis | 3 | S |
| E4 | **Tanya / Kerjakan** sebagai satu saklar (sama dengan S5) | Satu keputusan yang jelas | 4 | S |

## Ide: pintu ketik yang saling kenal

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| E5 | `@` mencari orang dan manager, **lalu file** | Satu pintu untuk menyebut apa pun | 5 | M |
| E6 | `#` untuk tugas, catatan, dan laporan: "seperti di #T-1044" | Merujuk tanpa menyalin | 4 | M |
| E7 | `/` dan `#` selalu menjawab, juga saat kosong: "Belum ada laporan" | Tidak terlihat rusak | 3 | S |
| E8 | Menu + menyebut ketiga pintu itu dengan contohnya | Bisa ditemukan | 3 | S |

## Ide: gambar

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| E9 | **Menandai langsung di gambar**: lingkaran, panah, angka. Alatnya sudah ada di penyunting screenshot, tinggal dibuka untuk gambar yang ditempel | Menunjuk bagian yang dimaksud | 5 | S |
| E10 | Gambar di kotak menjadi baris kecil, besar saat diklik | Tiga gambar sekarang memakan 200 px | 3 | S |
| E11 | "Pakai lagi" pada gambar lama di chat, langsung menjadi `[Gambar 1]` | Tidak perlu mencari filenya lagi | 3 | S |

## Ide: menulis tanpa khawatir

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| E12 | Tulisan yang terlalu panjang menawarkan "Jadikan lampiran" dan menyebut kelebihannya | Sekarang hanya ditolak | 3 | S |
| E13 | Pesan yang menunggu giliran bisa diubah atau ditarik sebelum dibaca manager | Salah tulis tidak masalah | 4 | S |
| E14 | "Belum terkirim" tetap ada di kotak saat server mati, lalu terkirim sendiri dengan izin sekali tekan | Tidak kehilangan tulisan | 4 | M |
| E15 | Saran perintah berdasarkan keadaan, paling banyak dua: "Rilis versi ini", "Lanjutkan yang tertunda". Hilang begitu mulai mengetik | Memulai tanpa berpikir | 3 | S |
| E16 | Esc di kotak pencarian mengosongkan kotaknya, dan tidak menghentikan pekerjaan | Sisa kecil dari perbaikan Esc, lihat `11-bug.md` | 4 | S |

## Yang saya kerjakan lebih dulu

**E9, E1, E5.**
