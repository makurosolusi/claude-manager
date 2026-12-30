# The voice reads words, not signs (T-2560)

Owner, 2026-12-31: "pada pengucapannya saat ini masih belum ada normalisasi angka dan tanda baca dan bahasa inggris dan
beberapa ejaan terdengar aneh, perbaiki ini agar tidak terdengar aneh".

## Cause (measured 31 Dec)

The reply goes to the local voice (Supertonic 3) as written. The voice knows letters only: no numbers, signs, abbreviations or
English. Heard back by the local listener: `3.37.0` "337 penola", `Control+Option+K` "Control Teroption Ploska",
`Rp1.250.000` and `$20` lose the currency, `12–15` "12-19", `QA`/`API`/`UI` garbled, "bug" "box", "Mac" "mat". The same
sentences written out in words came back right, every one. Background: `docs/research/voice-pronunciation-2026-12.md`.

## Way

One pure step in the one place every spoken text passes, `speakChain().speak` in `src/speech/speech.speak.ts`: the text becomes
plain words of its language just before the voice. Subtitles, chat text and usage rows keep the original.

| File | Holds |
|---|---|
| `src/speech/speech.words.ts` | `spokenWords(text, lang)`: the ordered steps. `id` and `en`; any other language comes back unchanged |
| `src/speech/speech.words.numbers.ts` | whole numbers to words, digit by digit, for `id` and `en` |
| `src/speech/speech.words.tables.ts` | per language: units, months, money, signs, abbreviations, letter names, keys |
| `src/speech/speech.words.english.ts` | English word → Indonesian spelling, only for `id`, only words proven better by ear test |

No dependency: the packages found are Rust or Python, or read decimals wrongly. No model: rules are instant and repairable word by word.

## What each thing becomes

Steps run in this order, so an earlier one keeps a later one off its text. After the last step no digit and none of
`+ / & % = → ~ ≈ × < > ≥ ≤ ± # @ ° $ € £ ⌘ ⌥ ⌃ ⇧ • ›` is left.

| # | Thing | Written | `id` | `en` |
|---|---|---|---|---|
| 1 | Shortcut | `Control+Option+K`, `⌃⌥K` | kontrol opsyen ka | Control Option K |
| | | `Cmd+Shift+S`, `Ctrl+C` | komen syif es · kontrol ce | Command Shift S · Control C |
| 2 | Date | `2026-12-31`, `31/12/2026` | tiga puluh satu Desember dua ribu dua puluh enam | December thirty-first, twenty twenty-six (only the ISO form; `31/12/2026` → thirty-one, twelve, twenty twenty-six) |
| 3 | Money | `Rp1.250.000`, `Rp 1.250.000,00` | satu juta dua ratus lima puluh ribu rupiah | one million two hundred fifty thousand rupiah |
| | | `Rp2,5 juta`, `Rp15.000/bulan` | dua koma lima juta rupiah · lima belas ribu rupiah per bulan | two point five million rupiah · fifteen thousand rupiah per month |
| | | `$20`, `US$ 20`, `20 USD`, `$0.05`, `€5` | dua puluh dolar · nol koma nol lima dolar · lima euro | twenty dollars · zero point zero five dollars · five euros; `$1` one dollar |
| 4 | Version | `3.37.0`, `v3.36`, `versi 3.36`, `macOS 15.6.1` | tiga titik tiga puluh tujuh titik nol · versi tiga titik tiga puluh enam | three point thirty-seven point zero |
| 5 | Time | `pukul 08.30`, `08:30` | pukul delapan tiga puluh | eight thirty |
| | | `pukul 07.05`, `pukul 08.00` | pukul tujuh lewat lima · pukul delapan | seven oh five · eight o'clock |
| | | `sekitar 08.30` (no "pukul"/"jam" before it) | sekitar pukul delapan tiga puluh | about eight thirty |
| | | `09.00–10.30` | pukul sembilan sampai sepuluh tiga puluh | nine o'clock to ten thirty |
| 6 | Range | `12–15 menit`, `2-3 hari`, `0,5–1,2 detik` | dua belas sampai lima belas menit | twelve to fifteen minutes |
| 7 | Percent | `99,5%` / `99.5%` | sembilan puluh sembilan koma lima persen | ninety-nine point five percent |
| 8 | Unit after a number | `286 ms`, `8 Mbit/s`, `17 MB`, `60 fps`, `390 px`, `20°C` | dua ratus delapan puluh enam milidetik · delapan megabit per detik · tujuh belas megabait · … piksel · dua puluh derajat selsius | milliseconds · megabits per second · megabytes · … |
| 9 | Times | `3x`, `3×`, `1440×900`, `2 × 3` | tiga kali · … kali … | three times · … by … |
| 10 | Ordinal | `ke-1`, `ke-2`, `ke-12` | pertama · kedua · kedua belas | `1st` first, `2nd` second, `12th` twelfth, `21st` twenty-first |
| 11 | Fraction | `1/2`, `1/4`, `3/4`, `8/10`, `24/7` | setengah · seperempat · tiga perempat · delapan dari sepuluh · dua puluh empat tujuh | one half · one quarter · three quarters · eight out of ten · twenty-four seven |
| 12 | Phone and long ids | `0812-3456-7890`, `+62 812 3456 7890`, a leading zero, more than 15 digits | digit by digit, a comma between the groups | same |
| 13 | Decimal | `0,3`, `3,14` (also `1.5` before a unit) | nol koma tiga · tiga koma satu empat | `3.14` three point one four |
| 14 | Grouped and whole | `4.847`, `10000`, `-5` | empat ribu delapan ratus empat puluh tujuh · sepuluh ribu · minus lima | `4,847`; a year 1900–2099: twenty twenty-six |
| 15 | Number with letters | `M1`, `A4`, `5G`, `1080p` | em satu · a empat · lima ge · seribu delapan puluh pe | letters and number apart: M one |
| 16 | Signs | `A → B`; `286 → 120` | koma, · menjadi | , · to |
| | | `<50`, `>50`, `≥3`, `≤3`, `~5`, `±5` | kurang dari · lebih dari · minimal · maksimal · sekitar · kurang lebih | less than · more than · at least · at most · about · plus or minus |
| | | `&`, `=`, `3+4`, `+5`, `C++` | dan · sama dengan · tiga tambah empat · plus lima · ce plus plus | and · equals · plus |
| | | `Windows/Linux`, `dan/atau`, `s/d` | Windows, Linux · dan atau · sampai dengan | Windows, Linux · and or |
| | | `—`, ` - `, `(…)`, `›`, `•`, `;` | a comma; never two in a row, none before `. ! ?` | same |
| | | emoji, leftover signs | dropped | dropped |
| 17 | Short words | `dll.`, `dsb.`, `dst.`, `yg`, `dgn`, `utk`, `tsb`, `hlm. 5`, `no. 5`, `vs`, `mis.` | dan lain-lain · dan sebagainya · dan seterusnya · yang · dengan · untuk · tersebut · halaman lima · nomor lima · versus · misalnya | `e.g.` for example, `i.e.` that is, `etc.` et cetera, `vs` versus, `no. 5` number five |
| 18 | Capital letters | tech list (`API`, `UI`, `URL`, `AI`, `QA`, `CPU`, `PDF`, `USB`, `TV`, `IP`, `TCP`, `HTML`, `CSS`, `CI`, `CLI`, `MCP`, `PR`, `OS`, `iOS`, `ID`…) | English letter names in Indonesian spelling: a pi ai · yu ai · yu ar el · e ai · kiu e | left as written |
| | | `HP`, `KTP`, `BRI`, `DPR`, `WIB` and any other 2–5 capitals without a vowel | Indonesian letter names: ha pe · ka te pe · we i be | left as written |
| | | capitals with a vowel that are not in the list (`BUKAN`, `WITA`, `README`) | left as written | left as written |
| 19 | English word | `file`, `browser`, `files` | the spelling of the list, any case; a plain `s` at the end is kept: fail · brauser · fails | not used |

## What the cleaner takes away today (`src/voice/voice.speech.ts`)

- `ke-12` goes missing (looks like an id). It must stay.
- `` `Control+Option+K` ``, `` `⌥V` `` and `` `3.37.0` `` in backticks go missing. They must stay; paths, calls and code still go.
- `<50 ms` loses its sign. A `<` or `>` right before a number stays, but not a `>` at the start of a line (a quote).

## Proof

1. Unit cases: the table above, both languages, plus: empty, only signs, very long (5,000 characters under 20 ms), twice gives the same.
2. The sentences in the owner's picture and the trial set spoken before and after, heard by the local listener (files only, no speakers).
3. The owner listens to one before/after clip.

## Details decided

- In `id`, `.` groups thousands and `,` is the decimal; in `en` the reverse. `1.5` in `id` right before a unit or % is a decimal ("satu koma lima"); any other `a.b` that is neither a time nor a group of thousands is read with "titik".
- A dotted `hh.mm` is a time when "pukul"/"jam" stands before it, WIB/WITA/WIT follows, the other side of its range is a time, or it has two digits on each side, is a valid time and no version word (versi, version, v, macOS, iOS, Windows, Android, Bun, Node, Chrome) stands before it. `hh:mm` is always a time.
- `id` numbers: sebelas, seratus, seribu, "satu juta", "satu miliar", "satu triliun". Decimals digit by digit.
- Letter names in `id`: a be ce de e ef ge ha i je ka el em en o pe ki er es te u ve we eks ye zet.
- Tech list, each with its own spelling: API "a pi ai", UI "yu ai", UX "yu eks", URL "yu ar el", QA "kiu e", AI "e ai", CPU "si pi yu", GPU "ji pi yu", PDF "pi di ef", USB "yu es bi", TV "ti vi", IP "ai pi", TCP "ti si pi", HTML "eich ti em el", CSS "si es es", CI "si ai", CLI "si el ai", MCP "em si pi", PR "pi ar", OS "o es", iOS "ai o es", macOS "mek o es", ID "ai di"; SSD, VPN, SSH, DNS, HTTP, HTTPS, SDK, TTS, PNG in the same way.
- English words, first list (more only after a listening test; the voice reads most English words right by itself): manager "menejer", Mac "mek", shortcut "syortkat", code "kod", bug "bag", office "ofis", tab "teb", dock "dok".
- The engine and the Mac's own voice both get the words. The usage row `chars` and the `tooLong` check keep counting the original text.

## Whole sentences

| Lang | Written | Spoken |
|---|---|---|
| id | Perkiraan bisa Anda coba tetap sekitar pukul 08.30. Uji Control+Option+K masih menunggu "Ya" Anda di kartu Mac. | Perkiraan bisa Anda coba tetap sekitar pukul delapan tiga puluh. Uji kontrol opsyen ka masih menunggu "Ya" Anda di kartu mek. |
| id | Versi 3.37.0 selesai 12–15 menit lagi, 99,5% lulus. | Versi tiga titik tiga puluh tujuh titik nol selesai dua belas sampai lima belas menit lagi, sembilan puluh sembilan koma lima persen lulus. |
| id | File kedua: 452 → 448 ms (8 Mbit/s). | File kedua: empat ratus lima puluh dua menjadi empat ratus empat puluh delapan milidetik, delapan megabit per detik. |
| en | Version 3.37.0 is ready at 8:30, about $20/month. | Version three point thirty-seven point zero is ready at eight thirty, about twenty dollars per month. |
| id | Halo Malik, semuanya sudah selesai. | the same, byte for byte |
| fr | Il est 8:30 | the same |
