# 02 · Widget di kolom Overview

Semua 14 widget dibuka satu per satu pada salinan dengan data contoh (kosong, normal, penuh), di layar lebar dan ukuran HP.

**Cara baca:** Nilai 1 sampai 5 (5 = paling terasa). Kerja: **S** di bawah 1 jam, **M** 1 sampai 3 jam, **L** lebih, dihitung sebagai waktu kerja saya.

## Masalah utamanya

- Kolom ini **4.400 px tingginya**, padahal yang terlihat hanya 852 px. Bapak harus menggulir lima layar.
- Saat tidak ada apa-apa, **11 kotak kosong memakan 3 layar penuh** hanya untuk berkata "belum ada".
- Yang paling mendesak tidak di atas. Pertanyaan untuk Bapak ada di baris ketiga, dan permintaan teman ada 6 layar di bawah.
- Hal yang sama muncul dua sampai tiga kali: di widget, di lonceng, dan di atas kotak pesan.

## Aturan baru yang saya usulkan

> **Sebuah kotak hanya muncul kalau ada yang perlu dikatakan.** "Tidak ada apa-apa" cukup satu baris untuk seluruh kolom, bukan satu kotak per widget. Widget yang Bapak nyalakan sendiri tetap ada, sebagai satu baris tipis.

**14 widget menjadi 4 kotak dan 1 baris:**

| Kotak baru | Gabungan dari | Isinya |
|---|---|---|
| **Butuh Bapak** | Work, Next up, permintaan teman | Yang menunggu jawaban, langsung dengan tombolnya |
| **Sedang dikerjakan** | Running, Team, Browser milik chat ini | Siapa, mengerjakan apa, sudah berapa lama |
| **Berikutnya** | Reminders, Scheduled jobs | Pengingat dan jadwal terdekat |
| **Orang** | Manager chats, Contacts | Percakapan terbaru, lalu siapa yang online |
| Satu baris di kepala kolom | This chat | Model, sisa ingatan, biaya |

Notes dan Images muncul saat ada isinya. Learning dan Telegram keluar dari kolom.

### Kolom ideal dalam tiga keadaan

**Bapak baru datang**
```
Opus 5.6 · ingatan 90% · $13.76
BUTUH BAPAK (3)
  robin bertanya: warna utamanya apa?     [Jawab]
  Halaman pembayaran selesai              [Bagus] [Buka]
  Cek situs gagal 2 jam lalu              [Jalankan lagi] [Kenapa]
SEJAK BAPAK PERGI   4 selesai, 1 catatan  [Lihat]
BERIKUTNYA   14:24 Bayar server · 18:00 Ringkasan berita
```

**Pekerjaan sedang berjalan**
```
SEDANG DIKERJAKAN (2)   daftar "@" jadi pohon, 0 dari 2
  Cody (coder)      daftarnya       2 menit
  Remy (reviewer)   ukuran HP       2 menit
BUTUH BAPAK   tidak ada
BERIKUTNYA   18:00 Ringkasan berita
```

**Tidak ada apa-apa**
```
Semua tenang. Tidak ada yang butuh Bapak.
BERIKUTNYA   18:00 Ringkasan berita
21 tugas menunggu tim                     [Mulai yang berikutnya]
```

Perkiraan tingginya 300, 260, dan 120 px, bukan 4.400.

## Putusan per widget

| Widget | Tinggi kosong / normal | Putusan |
|---|---|---|
| Work | tidak terlihat / 515 | Perbaiki, jadi "Butuh Bapak" |
| Next up | tidak terlihat / 325 | Gabung ke Work, selalu menyala |
| Reminders | 163 / 477 | Perbaiki, sembunyi saat kosong |
| Running | 274 / 233 | Gabung dengan Team |
| Team | 129 / 169 | Gabung ke Running |
| Browser | 389 / 582 | Perbaiki, sembunyi saat kosong |
| This chat | 151 / 151 | Ringkas jadi satu baris |
| Images | 226 / tergantung isi | Sembunyi saat kosong |
| Notes | 294 / 331 | Sembunyi saat kosong, mati sejak awal |
| Scheduled jobs | 412 / 279 | Perbaiki, sembunyi saat kosong |
| Learning | 366 / 366 | Keluarkan, pindah ke halaman Memory |
| Manager chats | 294 / 267 | Gabung dengan Contacts |
| Telegram | 227 / 325 | Keluarkan dari kolom |
| Contacts | 294 / 326 | Gabung dengan Manager chats |

## Ide per widget

### Work dan Next up → "Butuh Bapak"
Sekarang tertulis "To do 23", padahal hanya 2 yang butuh Bapak dan 21 dikerjakan tim sendiri. Next up adalah widget terbaik, tetapi tersembunyi sejak awal.

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W1 | Blok "Butuh Bapak" paling atas, pertanyaan lebih dulu, dengan kata-kata pertanyaannya sendiri | 5 | M |
| W2 | Next up menyala untuk semua orang dan menjadi bagian teratas blok ini | 5 | M |
| W3 | Tombol di barisnya: Jawab, Bagus, Kembalikan, Jalankan lagi, semuanya bisa dibatalkan | 4 | M |
| W4 | "Buka" langsung melompat ke pertanyaannya di chat, tidak pindah halaman | 4 | S |
| W5 | Antrean tim cukup satu baris: "21 menunggu tim" | 4 | S |
| W6 | Tab dipendekkan atau dihapus; tab ketiga sekarang terpotong | 3 | S |

### Reminders → "Berikutnya"
Widget paling enak dipakai: Done langsung jadi dan bisa dibatalkan. Tetapi satu pengingat memakan empat baris.

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W7 | Kotak satu baris "Ingatkan saya…" untuk menambah tanpa keluar dari chat | 5 | M |
| W8 | Dua baris per pengingat; kata "Global" dihapus | 4 | S |
| W9 | Kalau lebih dari 3 terlambat: "5 terlambat, pindahkan semua ke besok" | 4 | M |
| W10 | Tunda juga bisa dibatalkan, dengan pilihan utama "Besok pagi" | 3 | S |

### Scheduled jobs → "Berikutnya"
Saat kosong ini kotak terbesar, berisi contoh untuk programmer.

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W11 | Hanya yang gagal dan sedang berjalan yang tampil; sisanya satu baris "Berikutnya 18:00, ringkasan berita" | 5 | S |
| W12 | Baris yang gagal menyebut alasannya dan punya "Jalankan lagi" | 4 | S |
| W13 | Satu permintaan data untuk semua jadwal; sekarang satu per jadwal, 48 kali semenit dengan 12 jadwal | 4 | S |
| W14 | Contoh dalam bahasa sehari-hari, misalnya "Ringkas berita tiap pagi" | 3 | S |

### Running dan Team → "Sedang dikerjakan"

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W15 | Tulis "menunggu Bapak" dengan warna peringatan, bukan "sedang merencanakan" | 5 | S |
| W16 | Hilang saat tidak ada yang berjalan | 5 | S |
| W17 | Satu kotak dengan wajah tim di kepalanya, bukan dua | 4 | M |
| W18 | Satu nama di mana-mana: "Cody (coder)". Sekarang orang yang sama punya dua nama | 4 | S |
| W19 | Tampilkan juga pekerjaan di proyek lain, yang sekarang tidak terlihat dari sini | 4 | M |

### Browser
Browser milik proyek lain tampil dengan tulisan merah "Ended", padahal masih hidup.

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W20 | Hanya muncul kalau chat ini punya browser, atau ada yang butuh Bapak | 5 | S |
| W21 | Browser dari tempat lain jadi satu baris tertutup | 5 | S |
| W22 | "robin menunggu Bapak login" dengan satu tombol Ambil alih | 4 | M |
| W23 | Nama yang jelas per browser, supaya tidak salah menekan Stop | 4 | S |

### This chat

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W24 | Satu baris di kepala kolom: model, sisa ingatan, biaya | 4 | S |
| W25 | Simpan angka terakhir dan jamnya, ganti "not reported yet" | 4 | M |
| W26 | Di bawah 20%: "Chat ini hampir penuh. Mulai yang baru dengan ringkasan" | 4 | M |

### Images dan Notes

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W27 | Images muncul sejak gambar pertama; tombol ukuran dan pilih hanya di tampilan besar | 5 | S |
| W28 | Notes cukup di tombol atas; di kolom hanya "robin menulis catatan 10 menit lalu" | 4 | M |
| W29 | Catatan kosong tidak disimpan sebelum ada tulisan | 3 | S |

### Manager chats dan Contacts → "Orang"

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W30 | Permintaan bergabung pindah ke "Butuh Bapak" | 5 | S |
| W31 | Hanya yang belum dibaca atau menunggu Bapak yang tampil | 5 | S |
| W32 | Nama asli dan jamnya; sekarang tertulis "claude-manager 5" untuk manager bernama robin | 4 | S |
| W33 | Klik nama = menulis kepadanya; izin proyek pindah ke menu | 4 | S |
| W34 | Hanya yang online atau baru aktif; sisanya "6 lainnya", dengan "terakhir terlihat 6 hari lalu" | 4 | S |

### Learning dan Telegram

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W35 | Learning pindah ke halaman Memory; angkanya berubah per minggu dan tidak bisa ditindaklanjuti | 5 | S |
| W36 | Telegram keluar dari kolom; hanya muncul kalau ada pesan yang gagal terkirim | 4 | S |

## Ide untuk kolomnya

| No | Ide | Nilai | Kerja |
|---|---|---|---|
| W37 | Kotak kosong hilang (aturan di atas) | 5 | S |
| W38 | Di HP, panel terbuka dari atas, di bagian "Butuh Bapak". Sekarang terbuka di tengah | 5 | S |
| W39 | Satu nama untuk panel ini. Sekarang ada tiga: "Overview", "Hide activity", "Team and status" | 3 | S |
| W40 | Saat server mati, satu pesan untuk seluruh kolom, bukan empat pesan merah berbahasa teknis | 4 | S |
| W41 | Tulis "data 2 menit lalu" kalau sebuah angka sudah lama | 3 | S |
| W42 | Kotak tidak melompat saat sedang ditunjuk; yang baru masuk setelah Bapak berpaling | 4 | M |
| W43 | Pilihan yang sudah Bapak atur sendiri tidak diubah oleh aturan baru | 5 | S |

## Yang sudah bagus dan jangan diubah

Menggeser widget dengan mouse atau keyboard, menyembunyikan, urutan yang diingat, tampilan besar yang membuka dan menutup dengan rapi, dan tombol Done dengan Undo di Reminders.

## Langkah pertama yang saya sarankan

W37, W16, W11, W15, lalu W1 dengan W2. Lima ini sudah mengubah kolomnya dari "penuh tetapi kosong" menjadi "sedikit tetapi berguna".
