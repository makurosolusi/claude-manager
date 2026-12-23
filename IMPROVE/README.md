# Ide perbaikan halaman /workspace

Ditulis 23 Desember 2026 atas permintaan Bapak. **Ini daftar ide; belum ada yang dibuat**, kecuali dua bug yang merugikan (lihat `11-bug.md`).

> **Aturan:** aplikasi cerdas dengan fitur cerdas dan tidak merepotkan pengguna. Penjelasannya di `00-aturan.md`.

## Kesimpulan dalam empat kalimat

1. **Halaman ini belum bisa dipercaya sepenuhnya**: "apa yang butuh Bapak" punya empat angka berbeda, dan pekerjaan yang selesai masih tertulis berjalan.
2. **Terlalu banyak yang tampil**: 81 tombol, 18 ikon tanpa kata, dan kolom kanan setinggi 5 layar yang 3 layarnya kosong.
3. **Yang paling berguna justru tersembunyi**: membatalkan perubahan file, "Next up", dan pencarian isi chat yang belum ada.
4. **Jadi urutannya: benar dulu, lalu tenang, lalu pintar.** Fitur pintar di atas data yang salah hanya membuat salahnya lebih cepat.

## Isi folder

| File | Isinya | Ide |
|---|---|---|
| `00-aturan.md` | Aturan Bapak dan lima pertanyaan penguji | – |
| `01-butuh-bapak-dan-status.md` | Apa yang butuh Bapak, dan status yang benar | 26 |
| `02-widget.md` | 14 widget menjadi 4 kotak dan 1 baris | 43 |
| `03-chat-dan-jawaban.md` | Membaca jawaban, izin, nasib setiap pesan | 27 |
| `04-mencari-dan-berpindah.md` | Pencarian, judul chat, sidebar, kepala halaman | 24 |
| `05-kotak-pesan.md` | Tombol, "@", "#", "/", dan gambar | 16 |
| `06-bagian-tersembunyi.md` | Panel, jendela, menu, robot kecil, nama yang bertabrakan | 27 |
| `07-hp-dan-keyboard.md` | HP, pintasan, pembaca layar | 18 |
| `08-kecepatan-dan-kode.md` | Kecepatan dan susunan di balik layar | 16 |
| `09-kendali-dan-biaya.md` | Mode kerja, biaya, kata-kata yang jelas | 17 |
| `10-fitur-pintar.md` | Fitur pintar, dan yang tidak saya sarankan | 22 |
| `11-bug.md` | 2 sudah diperbaiki, 30 masih terbuka | – |
| `12-sumber-aplikasi-lain.md` | Catatan mentah dari aplikasi lain, dengan tautan (Inggris) | – |

Jumlahnya **236 ide**. Belasan di antaranya sengaja muncul di dua file, dengan tanda "sama dengan …".

## Sepuluh yang paling terasa

| # | Ide | No | Kerja |
|---|---|---|---|
| 1 | Setiap pertanyaan saya tercatat dan punya tombol jawaban; tidak perlu diulang di chat | B1 | S |
| 2 | Kotak kosong di kolom kanan hilang | W37 | S |
| 3 | Permintaan yang selesai ditutup sendiri, bisa dibatalkan | B11 | S |
| 4 | Satu daftar "Butuh Bapak", dijawab di tempat | B2, B5 | M |
| 5 | "3 file berubah · Lihat · Batalkan" di bawah jawaban | F1 | S |
| 6 | Judul chat yang berarti, bukan "baru" | D4 | S |
| 7 | Mencari di isi percakapan | D1 | M |
| 8 | Kartu izin dengan kalimat biasa dan tombol yang menyebut tindakannya | C17, C18 | S |
| 9 | "Sejak Bapak pergi" dalam tiga baris | B21 | M |
| 10 | Dari 11 ikon di atas menjadi 4 | D22 | S |

## Urutan yang saya sarankan

Waktunya perkiraan kerja saya dengan beberapa pembantu bersamaan, dilihat dari pekerjaan serupa hari ini. Setiap gelombang dipasang sendiri, jadi Bapak bisa mencoba dan berhenti kapan saja.

| Gelombang | Isinya | Yang Bapak rasakan | Perkiraan |
|---|---|---|---|
| **1. Benar** | X1 sampai X10, B1, B10, B11, B13, B17, C14 | Halaman berhenti berkata yang salah, dan pertanyaan tidak hilang | 2 sampai 3 jam |
| **2. Tenang** | W37, W16, W11, W15, W35, W36, C3, D22, D7, D10, F25, E1 | Layar lebih sepi, yang penting terlihat | 2 sampai 3 jam |
| **3. Mudah** | B2, B3, B5, W1, W2, F1, F4, C17, C18, C20, D4, D5, F12 | Menjawab dan menemukan tanpa berpindah | 3 sampai 5 jam |
| **4. Pintar** | B21, P1, P10, P15, D1, D2, S6, S9, E9 | Aplikasi yang tahu lebih dulu | 4 sampai 6 jam |
| **5. HP** | H1, H2, H3, H4, H11, P21 | Menjawab dengan satu ketukan dari HP | 2 sampai 4 jam |
| **6. Dasar** | K1, K2, K4, K11, K12, F10 | Tetap ringan di chat yang panjang | 3 sampai 5 jam |

K11 (satu sumber status) sebaiknya ikut di gelombang 3, karena B2 dan B3 berdiri di atasnya.

## Keputusan yang saya perlukan

**Satu saja: boleh saya mulai Gelombang 1?** Saran saya: ya. Isinya perbaikan, bukan perubahan selera.

Tiga hal lain baru perlu diputuskan saat gelombangnya tiba:
- **Bahasa tampilan** (F11): tetap Inggris, atau bisa Indonesia sepenuhnya? Saran saya: bisa Indonesia, mengikuti pilihan bahasa manager. Ini pekerjaan besar.
- **"Workspace board"** (F8): dihapus kalau memang tidak pernah dipakai?
- **Dua chat berdampingan** (D18): perlu, atau cukup berpindah cepat?

## Seberapa yakin

- Halaman utama, 14 widget, dan 71 dari 87 bagian tersembunyi **dibuka langsung** pada salinan dengan data contoh dan Claude tiruan.
- Penyebab di kode **dibaca**, sebagian belum dibuktikan dengan dijalankan.
- Dampak kecepatan **belum diukur**; karena itu K1 ada di depan.
- Halaman utama diperiksa pada versi 3.31.1, jadi setiap temuannya saya cek ulang di versi terbaru sebelum dikerjakan.
- Suara, mikrofon, HP sungguhan, dan pembaca layar sungguhan **belum dicoba**.
- Nilai 1 sampai 5 adalah penilaian saya. Bapak boleh mengubahnya langsung di filenya.
