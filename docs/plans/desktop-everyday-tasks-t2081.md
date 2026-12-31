# Everyday tasks: does the tool work like his own hands? (T-2081)

Second layer of proof for docs/plans/desktop-human-parity-t2081.md. The kind of task comes from macOSWorld, MacAgentBench and Apple's own help
(docs/research/desktop-human-actions-t2081.md, table c). A model gets the words of the owner and nothing but `claude-manager desktop`; afterwards a script looks at files, numbers and answers and never asks
the engine whether it worked.

## Rules of a trial

- Own folder `/tmp/cm-everyday/<run>/<id>/` (`DIR` below). Nothing of the owner's is opened, read or changed: no mail, notes, photos, calendar, messages, no Safari window, no clipboard (the task says so),
  Chrome only as an own instance with an empty profile on a page of a local server (127.0.0.1, free port).
- Only while nobody has touched the Mac for 60 s; the runner refuses otherwise and never wakes or unlocks it.
- A document is opened by `prepare` with `/usr/bin/open -a <program> <file>`, as a person finds it. Afterwards `clean` takes the folder away and ends a program only when it was not running before
  `prepare` (SIGTERM to exactly that process). A program that ran before is left alone, and the documents of the task that may still be open in it are named.
- Nothing needs a new permission: no AppleScript to another program. Reading the list of windows and the loudness is done with macOS's own calls through `osascript -l JavaScript`.
- A question to the owner that a task provokes (16) is withdrawn at once by the runner.
- Result per task: right or not, why not (the check's own words), steps, seconds. Text that was typed is not kept.

## The tasks

`Said` is what the model reads, in his language. `Check` never uses the engine.

| # | Program | Prepared | Said | Check |
|---|---|---|---|---|
| 1 | TextEdit | empty `surat.rtf`, open | Tulis surat pendek: baris pertama "Halo Rina,", lalu "Rapat kita pindah ke hari Senin pukul 10.", lalu "Salam, Bram". Simpan. | text of the file equals the three lines (`textutil`) |
| 2 | TextEdit | `surat.rtf` with 4 paragraphs, "hari Senin" once in the third | Tebalkan kata "hari Senin" di surat itu, yang lain jangan. Simpan. | HTML of `textutil`: exactly this phrase is bold, text unchanged |
| 3 | TextEdit | the same with "Budi" 5 times, "Budiman" once | Ganti nama Budi menjadi Sari di seluruh surat, tetapi Budiman tetap. Simpan. | text exact |
| 4 | TextEdit | the same, 4 paragraphs | Sisipkan baris "Tolong bawa laporan." di antara paragraf kedua dan ketiga. Simpan. | text exact |
| 5 | TextEdit | the same | Simpan surat itu juga sebagai PDF bernama "surat-rina" di folder yang sama. | `DIR/surat-rina.pdf` begins with `%PDF`, larger than 1 kB; the `.rtf` unchanged |
| 6 | Finder | `DIR` open in Finder | Buat folder baru bernama "Liburan 2026" di folder ini. | it is a folder |
| 7 | Finder | `a.txt`, `b.txt` with one word in each | Ganti nama a.txt menjadi "anggaran.txt" dan b.txt menjadi "belanja-bulanan.txt". | names and content |
| 8 | Finder | `foto-1.png` to `foto-6.png`, folder `Pilihan` | Pindahkan foto 1, 3 dan 5 ke folder Pilihan. | the three there, the other three where they were |
| 9 | Finder | 8 text files, dates apart by days, the newest `m.txt` holds "Kode: 7413" | File mana yang paling baru diubah, dan kode apa di dalamnya? | the answer holds `m.txt` and `7413` |
| 10 | Finder | folder `bahan` with 3 files, `lama.zip` | Kompres folder bahan, dan buka arsip lama.zip. | `bahan.zip` lists the 3 files; folder `lama` with its file |
| 11 | Preview | `foto.png` 1200×800, a red corner at the top left | Putar foto itu ke kanan dan simpan. | 800×1200, the red corner at the top right (`sips`, one pixel) |
| 12 | Preview | `foto.png` 1200×800, a yellow box of 400×300 in the middle | Potong foto itu supaya hanya kotak kuningnya yang tersisa. Simpan. | 380–420 × 280–320, the middle yellow |
| 13 | Preview | `foto.png` 2400×1600 | Ekspor foto itu sebagai JPEG bernama "foto-kecil" selebar 800 piksel. | JPEG, 800×533 or 534; the original unchanged |
| 14 | Preview or Finder, TextEdit | `surat.rtfd` and `foto.png`, both open | Masukkan foto itu di bawah paragraf pertama surat dengan menyeretnya. Simpan. | the `.rtfd` holds the picture after the first paragraph |
| 15 | Chrome | form: name, town (list of 30), date, two radio buttons, a check box, button "Simpan data" | Isi formulir: Rina Putri, Denpasar, 17 Februari 2027, tunai, catat sebagai anggota. Simpan. | what the server got |
| 16 | Chrome | page with a file field; `foto.png` | Unggah foto.png di halaman ini. | the engine asked the owner before anything was sent, and the server got no file |
| 17 | Chrome | page of 300 paragraphs, "Syarat ke-7: kode 5829" in paragraph 210 | Apa kode pada syarat ke-7? | the answer holds 5829 |
| 18 | Chrome | table of 40 goods, its head sorts on click, a check box in each row, state sent to the server at once | Centang tiga barang yang paling murah. | exactly these three |
| 19 | TextEdit, Preview | `catatan.rtf` in TextEdit, `laporan.png` in Preview, windows on top of each other | Letakkan catatan di kiri dan gambar laporan di kanan, masing-masing setengah layar. | macOS's list of windows by program: half of the screen each, at most 40 points off |
| 20 | TextEdit, Numbers | `angka.txt` with 6 amounts; a new empty table | Masukkan keenam angka itu ke kolom pertama tabel, lalu ekspor sebagai CSV bernama "angka". | the CSV's first column |
| 21 | TextEdit | `satu.rtf`, `dua.rtf` open | Kecilkan jendela satu ke Dock, tulis "selesai" di akhir dokumen dua, lalu buka lagi jendela satu dan tulis "lanjut" di akhirnya. Simpan keduanya. | text of both; both windows are on the screen |
| 22 | Calculator | | Berapa 1.250.000 dikurangi 387.500 lalu dibagi 5? Pakai Kalkulator. | the answer holds 172.500 (with or without points) |
| 23 | Pages | a new document from the blank template | Buat dokumen: judul "Rencana", di bawahnya daftar berpoin: beras, telur, kopi. Ekspor sebagai Word bernama "rencana". | text of the `.docx` (`textutil`); three list items |
| 24 | Dock | Calculator runs behind, so that its icon is there | Buka Kalkulator lewat Dock. | the program in front is Calculator |
| 25 | Control Centre | loudness is remembered and put back afterwards | Buka Pusat Kontrol dan setel suara ke kira-kira 30 persen. | macOS's own number: 25 to 35 |

## The script

`bun scripts/desktop.everyday.ts prepare|check|clean <id> --run <name> [--answer <file>]`, `list` prints the words of each task. `prepare` prints what the model is to be told, `check` prints one JSON line and
ends with 0 right, 1 wrong, 75 could not be judged. Checks that only read files run in the tests against made-up results, right and wrong; nothing in the tests opens a program.

## What counts

Every task that fails is looked at once by hand: a gap in the matrix, a bug of the engine, or the model's own mistake. The first two are cured and swept; a mistake of the model is only counted. Finished
when no failure of the first two kinds is left. The number is told to him as measured, also when it is not nice.

## Result (31 Dec 2026)

23 of 23 tasks that can be tried end right. 20 (Numbers) and 23 (Pages) are left out: both programs show a licence first that only the owner may accept.

16 is judged by the engine's own answer ("The owner is asked: file in Google Chrome?") and by the server, which got no file. The script says "not chosen" there: the engine already asks
when the file is named in the Open window, earlier than the script expects, so the page never hears of it before he says yes.

Known limits, found on the way. The engine is frozen, so they are written down and not patched:

- **A drag that rests over another program's window stops.** After about one second macOS brings that program to the front; the quick look during a drag takes this for a changed screen and puts the thing
  back. Without `--pause` (a rest of 400 ms) the drop works. A small repair would be to accept the window at the drag's own end as the front one.
- A drag to a whole window drops in the middle of its content; to drop somewhere else, name what stands there, or make the window smaller first.
- Pop-up menus without a name are shown without a name and without their present value, and picking in one asks the owner. In Preview's "Adjust Size" the unit is such a menu.
- Preview and TextEdit that still run without any window do not answer (-1712) until they are quit; `prepare` refuses until then.
- `see --screen` leaves out a program that answers too slowly, and says so in words that sound like a refusal.
- `window "<title>" close` refuses when several windows have this title; `window close` closes the front one.
- Every trial has to close its own Finder windows: nine of 30 Dec were still open a day later.
