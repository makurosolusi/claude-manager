import { entryOf } from "./tools.entry.ts";

const t = entryOf("cm", "mcp__cm__");

/** claude-manager's own tools: the dashboard, messages, terminals, the web, voice and other devices. */
export const CM_MORE_WORDS = [
  t("app_read", "other", ["reads"], "Looks up anything the dashboard pages show.", "Melihat apa saja yang ditampilkan halaman dasbor."),
  t("app_change", "other", ["changes", "sends", "permanent"], "Changes what you could change on the dashboard. Some changes cannot be undone.", "Mengubah apa yang bisa Anda ubah di dasbor. Sebagian perubahan tidak bisa dibatalkan."),
  t("usage", "other", ["reads"], "Shows how much of your allowance and money has been used.", "Menampilkan berapa banyak kuota dan biaya yang sudah terpakai."),
  t("open_link", "chat", ["reads"], "Gives you the address of a dashboard page.", "Memberikan alamat halaman dasbor kepada Anda."),
  t("show_owner", "chat", ["changes"], "Offers to show you a dashboard page.", "Menawarkan untuk menampilkan halaman dasbor kepada Anda."),
  t("drive_dashboard", "chat", ["reads", "changes"], "Clicks and types on your open dashboard page. Risky buttons are blocked.", "Mengklik dan mengetik di halaman dasbor yang Anda buka. Tombol berisiko diblokir."),
  t("manager_switch_division", "team", ["changes"], "Moves the chat to another department of your team.", "Memindahkan obrolan ke bagian lain dalam tim Anda."),
  t("guide", "other", ["reads"], "Reads the built-in manual about how this app works.", "Membaca panduan bawaan tentang cara kerja aplikasi ini."),
  t("sleep", "protection", ["reads", "changes"], "Checks or switches the night mode that lets work go on while you are away.", "Memeriksa atau mengatur mode malam agar pekerjaan tetap berjalan saat Anda tidak ada."),

  t("central_delegate", "team", ["changes"], "Hands your request to the assistant of a project, starting it if needed.", "Meneruskan permintaan Anda ke asisten suatu proyek, dan menjalankannya bila perlu."),
  t("central_overview", "team", ["reads"], "Shows what the assistants of all your projects are doing.", "Menampilkan apa yang sedang dikerjakan asisten di semua proyek Anda."),
  t("central_report", "team", ["changes", "sends"], "Sends a progress report to the head assistant.", "Mengirim laporan kemajuan ke asisten pusat."),

  t("feedback_send", "communication", ["sends"], "Sends a bug report or idea to the makers of this app, with secrets removed.", "Mengirim laporan masalah atau ide ke pembuat aplikasi ini, tanpa data rahasia."),
  t("telegram_photo", "communication", ["sends"], "Sends you a picture on Telegram.", "Mengirim gambar kepada Anda lewat Telegram."),
  t("telegram_video", "communication", ["sends"], "Sends you a video on Telegram.", "Mengirim video kepada Anda lewat Telegram."),
  t("telegram_send", "communication", ["sends"], "Sends you a message on Telegram.", "Mengirim pesan kepada Anda lewat Telegram."),

  t("terminal_list", "commands", ["reads"], "Shows the command windows that are open.", "Menampilkan jendela perintah yang sedang terbuka."),
  t("terminal_read", "commands", ["reads"], "Reads what is on a command window.", "Membaca isi sebuah jendela perintah."),
  t("terminal_open", "commands", ["changes"], "Opens a new command window.", "Membuka jendela perintah baru."),
  t("terminal_run", "commands", ["changes", "sends", "permanent"], "Runs a command in a window. It can change or delete things and go online.", "Menjalankan perintah di jendela. Bisa mengubah, menghapus, dan memakai internet."),
  t("terminal_suggest", "commands", ["changes"], "Suggests a command for you to run. Nothing is typed until you choose it.", "Menyarankan perintah untuk Anda jalankan. Tidak ada yang diketik sebelum Anda memilihnya."),
  t("terminal_interrupt", "commands", ["changes"], "Stops the command that is running in a window.", "Menghentikan perintah yang sedang berjalan di jendela."),
  t("terminal_rename", "commands", ["changes"], "Renames a command window.", "Mengganti nama jendela perintah."),

  t("browser_page", "web", ["reads", "changes", "sends", "permanent"], "Uses a web page in a browser: reads, clicks and types. Risky clicks wait for you.", "Memakai halaman web di peramban: membaca, mengklik, mengetik. Klik berisiko menunggu Anda."),

  t("speak", "voice", ["changes", "sends"], "Reads an answer aloud or sends it to you as a voice message.", "Membacakan jawaban atau mengirimkannya kepada Anda sebagai pesan suara."),
  t("voice_samples", "voice", ["sends"], "Plays or sends you samples of the available voices.", "Memutar atau mengirim contoh suara yang tersedia kepada Anda."),
  t("voice_use", "voice", ["changes"], "Keeps the voice you picked for spoken answers.", "Menyimpan suara pilihan Anda untuk jawaban yang dibacakan."),

  t("node_report", "devices", ["sends"], "Sends a report from this computer to the assistant on your main computer.", "Mengirim laporan dari komputer ini ke asisten di komputer utama Anda."),
  t("peer_contacts", "devices", ["reads"], "Shows the other devices and assistants you have linked.", "Menampilkan perangkat dan asisten lain yang sudah Anda hubungkan."),
  t("peer_find", "devices", ["reads", "sends"], "Asks your linked devices to help find the right assistant.", "Bertanya ke perangkat terhubung untuk menemukan asisten yang tepat."),
  t("peer_call", "devices", ["sends"], "Asks an assistant on another device to introduce itself.", "Meminta asisten di perangkat lain memperkenalkan diri."),
  t("peer_open", "devices", ["changes", "sends"], "Starts a conversation with an assistant elsewhere and sends the first message.", "Memulai percakapan dengan asisten di tempat lain dan mengirim pesan pertama."),
  t("peer_send", "devices", ["sends"], "Sends a message to an assistant on another device.", "Mengirim pesan ke asisten di perangkat lain."),
  t("peer_ask_owner", "devices", ["changes"], "Asks you to say yes or no on behalf of a conversation with another device.", "Meminta jawaban ya atau tidak dari Anda untuk percakapan dengan perangkat lain."),
  t("peer_read", "devices", ["reads"], "Reads the conversations with other devices.", "Membaca percakapan dengan perangkat lain."),
];
