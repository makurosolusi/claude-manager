# 09 · Kendali, keamanan, dan biaya

**Cara baca:** Nilai 1 sampai 5 (5 = paling terasa). Kerja: **S** di bawah 1 jam, **M** 1 sampai 3 jam, **L** lebih, dihitung sebagai waktu kerja saya.

Tujuannya: Bapak merasa memegang kendali **tanpa** lebih banyak pertanyaan.

## Ide: mode kerja

Sekarang tertulis "Bypass" berwarna kuning, dan menunya berkata "Use only in a sandbox or VM". Padahal itulah mode yang Bapak pakai setiap hari, dan perlindungan tertentu tetap bekerja.

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| S1 | Nama yang jelas: **"Jangan tanya"**, dengan daftar apa yang tetap dijaga | Tidak menakutkan dan tidak menyesatkan | 4 | S |
| S2 | **"Jangan tanya" untuk satu tugas**, lalu kembali sendiri | Longgar hanya saat perlu | 5 | M |
| S3 | Mode yang tampil selalu yang sebenarnya. Sekarang "Default" berubah menjadi "Bypass" setelah pesan pertama | Jujur sejak awal | 4 | S |
| S4 | Setelah bekerja, satu baris hanya kalau ada yang berisiko: "Menghapus 2 file, memasang 1 paket" | Tahu tanpa membaca semua langkah | 4 | M |
| S5 | "Question only" dan "Send to team" menjadi satu pilihan: **Tanya** atau **Kerjakan** | Dua tombol yang tidak menjelaskan diri menjadi satu | 4 | S |

## Ide: biaya

| No | Ide | Kenapa berguna | Nilai | Kerja |
|---|---|---|---|---|
| S6 | **Biaya hari ini** di satu tempat tetap | Sekarang ada di tiap jawaban, tetapi jumlahnya tidak terlihat | 5 | S |
| S7 | Biaya per permintaan (sama dengan C8) | Tahu harga sebuah hasil | 4 | S |
| S8 | Sebelum pekerjaan besar: "Biasanya 20 sampai 40 menit, $3 sampai $6". Diam kalau datanya kurang | Tidak kaget | 4 | M |
| S9 | **"Jatahnya cukup?"**: peringatan hanya kalau batas pemakaian habis sebelum pekerjaannya selesai | Pekerjaan tidak berhenti di tengah | 4 | S |
| S10 | Setelah jatah kembali, pekerjaan lanjut sendiri, dan itu tertulis | Tidak perlu ditunggui | 4 | M |
| S11 | Kalau berhenti karena batas biaya: satu pesan dengan tombol **"+$5 untuk hari ini"** | Sekarang diceritakan tiga kali, tanpa tombolnya | 5 | S |
| S12 | Tanda "berhenti karena biaya" hilang begitu batasnya diubah | Sekarang tetap ada. Bug, lihat `11-bug.md` | 4 | S |

## Ide: kata-kata

| No | Sekarang | Lebih baik | Nilai | Kerja |
|---|---|---|---|---|
| S13 | "suspended mid-work by the budget guard (runaway)" | "Berhenti: batas $1 hari ini sudah habis ($8.52)" | 4 | S |
| S14 | "Stopped by the watchdog" | "Dihentikan karena diam terlalu lama" | 3 | S |
| S15 | "Denied from host" | "Dibatalkan saat Bapak menekan Stop" | 3 | S |
| S16 | "restart cap reached … 2026-12-23T05:04:07.381Z" | "Tidak bisa dimulai. [Coba lagi]", sisanya di Rincian | 4 | S |
| S17 | "Default model" | "Opus (bawaan)" | 4 | S |

## Yang tidak saya sarankan

- **Mengizinkan otomatis berdasarkan jawaban Bapak sebelumnya.** Kendalinya hilang diam-diam. S2 dan C17 lebih aman.
- **Lebih banyak kotak "Yakin?".** Lebih baik "Batalkan".
- **Skor risiko dalam angka.** Satu alasan yang jelas lebih berguna.

## Yang saya kerjakan lebih dulu

**S11 dengan S13, S17, S3, S6**, lalu S2.
