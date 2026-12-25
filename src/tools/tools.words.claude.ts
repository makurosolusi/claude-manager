import { entryOf } from "./tools.entry.ts";

const t = entryOf("claude-code", "");

/** Claude Code's own tools. */
export const CLAUDE_WORDS = [
  t("Read", "files", ["reads"], "Opens a file on your computer and reads it. Nothing is changed.", "Membuka dan membaca file di komputer Anda. Tidak ada yang diubah."),
  t("Grep", "files", ["reads"], "Searches inside your files for a word or pattern. Nothing is changed.", "Mencari kata atau pola di dalam file Anda. Tidak ada yang diubah."),
  t("Glob", "files", ["reads"], "Finds files by their names. Nothing is changed.", "Menemukan file berdasarkan namanya. Tidak ada yang diubah."),
  t("LSP", "files", ["reads"], "Looks up how your program code fits together, such as where something is defined.", "Menelusuri hubungan antarbagian kode program Anda, misalnya di mana sesuatu dibuat."),
  t("Write", "files", ["changes", "permanent"], "Creates a file or replaces everything in it. What was there before can be lost.", "Membuat file atau mengganti seluruh isinya. Isi sebelumnya bisa hilang."),
  t("Edit", "files", ["changes"], "Changes part of a file on your computer.", "Mengubah sebagian isi file di komputer Anda."),
  t("MultiEdit", "files", ["changes"], "Makes several changes to one file in one go.", "Melakukan beberapa perubahan pada satu file sekaligus."),
  t("NotebookEdit", "files", ["changes"], "Changes the contents of a data notebook file.", "Mengubah isi file buku catatan data."),

  t("Bash", "commands", ["reads", "changes", "sends", "permanent"], "Runs any command on your computer. It can change or delete things and go online.", "Menjalankan perintah apa pun di komputer Anda. Bisa mengubah, menghapus, dan memakai internet."),
  t("PowerShell", "commands", ["reads", "changes", "sends", "permanent"], "Runs any Windows command. It can change or delete things and go online.", "Menjalankan perintah Windows apa pun. Bisa mengubah, menghapus, dan memakai internet."),
  t("Monitor", "commands", ["reads", "changes", "sends", "permanent"], "Runs a command in the background and watches what it prints.", "Menjalankan perintah di latar belakang dan memantau hasil yang muncul."),
  t("BashOutput", "commands", ["reads"], "Reads what a command running in the background has printed.", "Membaca hasil dari perintah yang berjalan di latar belakang."),
  t("KillShell", "commands", ["changes"], "Stops a command that is running in the background.", "Menghentikan perintah yang sedang berjalan di latar belakang."),

  t("WebFetch", "web", ["reads", "sends"], "Opens a web page and reads it. The page address is sent to that website.", "Membuka dan membaca halaman web. Alamat halaman dikirim ke situs tersebut."),
  t("WebSearch", "web", ["reads", "sends"], "Searches the internet. The search words are sent to a search service.", "Mencari di internet. Kata pencarian dikirim ke layanan pencari."),

  t("Agent", "team", ["changes"], "Starts a helper that works on part of the job, using more of your allowance.", "Memulai pembantu untuk mengerjakan sebagian tugas, sehingga kuota Anda terpakai lebih banyak."),
  t("Task", "team", ["changes"], "Starts a helper that works on part of the job (the older form).", "Memulai pembantu untuk mengerjakan sebagian tugas (bentuk lama)."),
  t("SendMessage", "team", ["changes", "sends"], "Sends a message to a helper, the manager or another Claude session, even on another machine.", "Mengirim pesan ke pembantu, manager atau sesi Claude lain, juga di mesin lain."),
  t("Workflow", "team", ["changes"], "Runs a planned series of steps with several helpers, which can use a lot of your allowance.", "Menjalankan rangkaian langkah dengan beberapa pembantu, yang bisa memakai banyak kuota Anda."),
  t("TaskStop", "team", ["changes"], "Stops a helper or a job that is running in the background.", "Menghentikan pembantu atau pekerjaan yang berjalan di latar belakang."),
  t("TaskOutput", "team", ["reads"], "Reads the result of a helper or a job running in the background.", "Membaca hasil pembantu atau pekerjaan yang berjalan di latar belakang."),

  t("TaskCreate", "tasks", ["changes"], "Adds a task to the manager's to-do list.", "Menambahkan tugas ke daftar kerja manager."),
  t("TaskGet", "tasks", ["reads"], "Reads the details of one task on the to-do list.", "Membaca rincian satu tugas di daftar kerja."),
  t("TaskList", "tasks", ["reads"], "Shows the tasks on the to-do list.", "Menampilkan tugas yang ada di daftar kerja."),
  t("TaskUpdate", "tasks", ["changes"], "Changes a task on the to-do list, for example marks it done.", "Mengubah tugas di daftar kerja, misalnya menandainya selesai."),
  t("TodoWrite", "tasks", ["changes"], "Writes or updates the manager's short checklist for the current job.", "Menulis atau memperbarui daftar periksa singkat untuk pekerjaan saat ini."),

  t("AskUserQuestion", "chat", ["reads", "sends"], "Asks you a question with choices and waits. It may also reach you on Telegram.", "Mengajukan pertanyaan berpilihan dan menunggu. Bisa juga sampai ke Telegram Anda."),
  t("EnterPlanMode", "chat", ["changes"], "Switches to planning first: the manager looks around before changing anything.", "Beralih ke tahap merencanakan: manager memeriksa dulu sebelum mengubah apa pun."),
  t("ExitPlanMode", "chat", ["changes", "sends"], "Shows you a plan and asks to start it. The request may also reach you on Telegram.", "Menunjukkan rencana dan meminta izin memulainya. Permintaan bisa juga sampai ke Telegram Anda."),
  t("EnterWorktree", "files", ["changes"], "Makes a separate copy of the project to work in, so your main copy stays untouched.", "Membuat salinan proyek terpisah untuk dikerjakan, agar salinan utama Anda tidak tersentuh."),
  t("ExitWorktree", "files", ["changes", "permanent"], "Leaves the separate copy of the project and can delete it with any unsaved work.", "Keluar dari salinan proyek terpisah dan bisa menghapusnya beserta pekerjaan yang belum disimpan."),

  t("CronCreate", "schedule", ["changes"], "Sets something for the manager to do later or on a timetable.", "Menjadwalkan sesuatu untuk dikerjakan manager nanti atau secara berkala."),
  t("CronList", "schedule", ["reads"], "Shows what the manager has scheduled.", "Menampilkan apa saja yang sudah dijadwalkan manager."),
  t("CronDelete", "schedule", ["changes"], "Cancels something the manager had scheduled.", "Membatalkan sesuatu yang sudah dijadwalkan manager."),
  t("ScheduleWakeup", "schedule", ["changes"], "Sets a time for the manager to carry on by itself.", "Menentukan waktu agar manager melanjutkan pekerjaan sendiri."),
  t("RemoteTrigger", "schedule", ["reads", "changes", "sends"], "Manages jobs that run on Anthropic's online service, and can start them.", "Mengelola pekerjaan yang berjalan di layanan daring Anthropic, termasuk memulainya."),

  t("Skill", "skills", ["reads"], "Loads a saved set of instructions for a kind of job, which the manager then follows.", "Memuat kumpulan petunjuk tersimpan untuk jenis pekerjaan tertentu, lalu manager mengikutinya."),
  t("ToolSearch", "other", ["reads"], "Looks up extra abilities the manager can use.", "Mencari kemampuan tambahan yang bisa dipakai manager."),
  t("ListMcpResourcesTool", "other", ["reads"], "Shows what information connected add-on services offer.", "Menampilkan informasi yang disediakan layanan tambahan yang terhubung."),
  t("ReadMcpResourceTool", "other", ["reads"], "Reads information from a connected add-on service.", "Membaca informasi dari layanan tambahan yang terhubung."),
];

/** Claude Code tools no role list or capability table names, so the stale check knows they are real. */
export const EXTRA_BUILTINS: readonly string[] = [
  "AskUserQuestion", "ToolSearch", "Workflow", "EnterPlanMode", "ExitPlanMode", "EnterWorktree", "ExitWorktree", "TaskOutput", "BashOutput",
  "KillShell", "CronList", "CronDelete", "ListMcpResourcesTool", "ReadMcpResourceTool",
];
