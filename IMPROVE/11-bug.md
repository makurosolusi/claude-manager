# 11 · Bug yang ditemukan saat memeriksa

Bug bukan ide. Sebaiknya diperbaiki tanpa menunggu pilihan Bapak soal ide-ide lain.

**Sumber:** H = halaman utama (diperiksa pada versi 3.31.1, perlu dicek ulang di versi terbaru), W = widget, T = bagian tersembunyi (keduanya di versi terbaru).

## Sudah diperbaiki dan terpasang

| Bug | Akibatnya |
|---|---|
| Esc untuk menutup menu, jendela, atau panel ikut menghentikan pekerjaan dan **menolak izin yang menunggu** | Rilis bisa tertolak oleh tombol "tutup" |
| Alamat dashboard tanpa tambahan membuka halaman kosong; sepuluh tautan lama juga | Harus memuat ulang |

## Bisa membuat kehilangan sesuatu

| No | Bug | Sumber | Kerja |
|---|---|---|---|
| X1 | **Undo setelah Archive tidak mengembalikan chat seperti semula**: namanya hilang dan sesinya terputus. Dicoba sekali | T | M |
| X2 | **Jadwal yang gagal terlihat sehat** kalau server tidak menjawab | W | S |
| X3 | Pesan gagal terkirim hanya punya "Dismiss"; tulisannya baru kembali setelah dimuat ulang | H | S |
| X4 | Menutup terminal langsung mematikan perintah yang sedang jalan, tanpa bertanya | T | S |
| X5 | Esc di kotak "Find a project" dan "Search chats" masih bisa menghentikan pekerjaan yang berjalan. Izin sudah aman | T, kode | S |

## Status yang salah

| No | Bug | Sumber | Kerja |
|---|---|---|---|
| X6 | "All clear, nothing is waiting on you" di samping izin yang menunggu | H | S |
| X7 | "Working" dan "Not started" bersamaan untuk pekerjaan yang sudah selesai | screenshot, kode | S |
| X8 | "1 file changed" menghitung folder kerja pembantu | screenshot, kode | S |
| X9 | "robin is planning" saat robin menunggu jawaban Bapak | W | S |
| X10 | Pertanyaan tampil sebagai "AskUserQuestion", dan barisnya tidak bisa diklik | W | S |
| X11 | Menu robot menulis "Nothing running" saat 4 pembantu bekerja | T | M |
| X12 | Browser yang masih hidup tertulis "Ended" berwarna merah | W | S |
| X13 | Chat yang berhenti karena error tertulis "paused", dan tidak dihitung lonceng | H | S |
| X14 | "Paused by budget" tetap ada setelah batasnya dimatikan | H | S |
| X15 | Angka di tab Changes lama sampai tabnya dibuka | T | S |
| X16 | "Looking for agent browsers…" tidak pernah selesai. Perlu dicek di komputer bersih | T | S |
| X17 | Pesan "berubah di disk" tetap ada setelah bentroknya selesai | T | S |

## Nama, tautan, dan tampilan

| No | Bug | Sumber | Kerja |
|---|---|---|---|
| X18 | Percakapan manager menulis "claude-manager 5", bukan "robin" | W | S |
| X19 | Pembantu yang sama punya dua nama: "Cody" dan "Coder" | W | S |
| X20 | "Buka" pada pertanyaan membawa ke halaman lain, padahal pertanyaannya di chat yang sedang terbuka | W | S |
| X21 | Tautan ke chat tanpa proyek terbuka di proyek yang salah | H | S |
| X22 | Di HP, tombol Kembali menutup chatnya, tetapi Notes tetap terbuka di atas | T | M |
| X23 | Di HP, panel ringkasan terbuka di tengah, melewati yang butuh Bapak | W | S |
| X24 | Esc saat membuat grup baru meninggalkan grup kosong | T | S |
| X25 | Panah naik pada angka yang turun, di Learning | W | S |
| X26 | Pesan teknis "GET /api/peers failed (0)" tampil apa adanya | W | S |
| X27 | Pemberitahuan di terminal yang dikecilkan hanya selebar satu kata | T | S |
| X28 | Tab ketiga di widget Work terpotong | H | S |
| X29 | Kursor hilang setelah Esc di enam tempat | T | S |
| X30 | Satu permintaan data per jadwal, 48 kali semenit | W | S |

## Usul

Kerjakan **X1 sampai X10** lebih dulu dalam satu putaran. Sebagian besar kecil, dan semuanya soal kepercayaan: halaman ini harus benar sebelum menjadi pintar.
