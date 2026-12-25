import { words } from "../../lang/lang.ts";

/**
 * Why a run was refused or stopped, in plain words. A run line keeps the English sentence of src/toolbox; the first rule that fits it
 * names its words. test/web.tools.reason.test.ts walks the sentences in the source, so a new one without words is noticed there.
 */
const REASON_SAY = words(
  {
    copy: "the copy made for this run was not the same as the stored tool",
    ended: "the agent or the app ended it early",
    testTooLong: "the whole test took too long, so it has no result",
    nested: "the app itself runs in a closed-off space here, so it cannot close off a tool",
    missing: "this computer lacks the program \"bubblewrap\", which keeps a tool inside its limits",
    platform: "the app cannot keep a tool inside its limits on this kind of computer yet",
    linuxWeb: "tools that use the internet do not run on Linux yet",
    tooMany: "a folder it would use has too many files to check them all first",
    check: "a safety check on this computer did not pass, so the tool was not started",
    notStarted: "the tool could not be started",
    leftovers: "the app could not make sure that everything the tool started had ended",
    homeFolder: "the project is your home folder, the temporary folder or one above them, which is too much to open to a tool",
    folder: "a folder it needs cannot be given to a tool, for example because it is missing or a link",
    sites: "the tool does not name a proper website it may reach",
    mainFile: "the app cannot run the tool's main file",
    limits: "the tool's limit on time or output cannot be used",
    changed: "the tool was changed outside the app",
    notSaved: "the result could not be saved",
    notFinished: "the app could not see the run through to its end",
    hiddenCase: "one of its test cases went past the tool's limits; what it printed stays hidden, because this agent may not use the internet",
    noWeb: "this agent may not use the internet, and the tool does",
  },
  {
    copy: "salinan untuk dijalankan tidak sama dengan alat yang tersimpan",
    ended: "agen atau aplikasi mengakhirinya lebih awal",
    testTooLong: "seluruh ujinya terlalu lama, jadi tidak ada hasilnya",
    nested: "aplikasi sendiri berjalan di ruang tertutup di sini, jadi tidak bisa membatasi alat",
    missing: "di komputer ini belum ada program \"bubblewrap\", yang menjaga alat tetap dalam batasnya",
    platform: "aplikasi belum bisa menjaga alat tetap dalam batasnya di jenis komputer ini",
    linuxWeb: "alat yang memakai internet belum bisa berjalan di Linux",
    tooMany: "folder yang akan dipakai berisi terlalu banyak file untuk diperiksa semuanya dulu",
    check: "pemeriksaan keamanan di komputer ini tidak lolos, jadi alat tidak dijalankan",
    notStarted: "alat ini tidak bisa dijalankan",
    leftovers: "aplikasi tidak bisa memastikan semua yang dijalankan alat ini sudah berakhir",
    homeFolder: "proyeknya adalah folder pribadi Anda, folder sementara, atau folder di atasnya, terlalu luas untuk dibuka bagi alat",
    folder: "folder yang diperlukan tidak bisa diberikan ke alat, misalnya karena tidak ada atau berupa tautan",
    sites: "alat ini tidak menyebut situs yang benar untuk dijangkau",
    mainFile: "aplikasi tidak bisa menjalankan file utama alat ini",
    limits: "batas waktu atau keluaran alat ini tidak bisa dipakai",
    changed: "alat ini diubah dari luar aplikasi",
    notSaved: "hasilnya tidak bisa disimpan",
    notFinished: "aplikasi tidak bisa mengikuti jalannya sampai selesai",
    hiddenCase: "salah satu contoh ujinya melewati batas alat; hasil cetaknya tetap disembunyikan, karena agen ini tidak boleh memakai internet",
    noWeb: "agen ini tidak boleh memakai internet, sedangkan alat ini memakainya",
  },
);

/** Only the last two are wide: they wrap a reason of the system itself. */
const RULES: readonly [keyof ReturnType<typeof REASON_SAY>, RegExp][] = [
  ["notStarted", /the sandbox never started the script/],
  ["nested", /already inside a sandbox/],
  ["missing", /bwrap is not installed/],
  ["platform", /no confinement for platform/],
  ["linuxWeb", /tools with network are not supported on Linux/],
  ["check", /self-check on |the confinement did not start|control failed without|not refused: |the work folder is not usable|the proxy did not hold|cannot be found again to end it|probe failed|cannot open a terminal/],
  ["copy", /the private copy of tool .* differs/],
  ["hiddenCase", /case \d+ was refused by the limits/],
  ["noWeb", /your role may not use the web/],
  ["ended", /the test was cancelled|the run was cancelled/],
  ["testTooLong", /the test took too long/],
  ["tooMany", /folder has more than .* entries/],
  ["leftovers", /cannot kill |cannot list the processes|cannot check the mark/],
  ["homeFolder", /must not be the (?:home|temp) folder/],
  ["folder", /must be an absolute path|cannot be used: |is not a (?:folder|file): |must not contain each other|projectDir is needed/],
  ["sites", /network needs at least one host|not a host name: /],
  ["mainFile", /entry is not inside|entry must be a /],
  ["limits", /timeoutMs must be|maxOutput must be/],
  ["changed", /was changed without the app/],
  ["notSaved", /could not record |cannot record |written without announcing/],
  ["notFinished", /could not finish |the run did not end cleanly/],
  ["notStarted", /could not run .*: /],
];

/** The plain words for a reason the app wrote down; undefined for one nobody gave words yet. */
export function reasonWords(raw: string): string | undefined {
  const rule = RULES.find(([, re]) => re.test(raw));
  return rule && REASON_SAY()[rule[0]];
}
