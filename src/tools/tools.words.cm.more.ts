import { entryOf } from "./tools.entry.ts";

const t = entryOf("cm", "mcp__cm__");

/** claude-manager's own tools: the dashboard, messages, terminals, the web, voice and other devices. */
export const CM_MORE_WORDS = [
  t("app_read", "other", ["reads"], "Looks up what the dashboard shows, such as helpers, spending, devices and settings.", "Melihat isi dashboard, misalnya helper, pemakaian, perangkat, dan pengaturan."),
  t("app_change", "other", ["changes", "sends", "permanent"], "Changes things as the dashboard can, settings too. Hard-to-undo changes need a second confirm step.", "Mengubah hal seperti di dashboard, termasuk pengaturan. Perubahan yang sulit dibatalkan perlu konfirmasi."),
  t("usage", "other", ["reads"], "Shows how much of the AI allowance was used and roughly what it cost.", "Menampilkan berapa kuota AI yang terpakai dan perkiraan biayanya."),
  t("open_link", "chat", ["reads"], "Gives the address of a dashboard page. It opens nothing.", "Memberikan alamat halaman dashboard. Tidak membuka apa pun."),
  t("show_owner", "chat", ["changes"], "Offers to show you a spot on your open dashboard. It opens only when you click.", "Menawarkan menunjukkan suatu bagian di dashboard Anda. Baru terbuka setelah Anda klik."),
  t("drive_dashboard", "chat", ["reads", "changes", "sends"], "Opens pages, clicks and types on your open dashboard; a click can send something. Protected things stay yours.", "Membuka halaman, mengklik, mengetik di dashboard Anda; satu klik bisa mengirim sesuatu. Hal yang dilindungi diserahkan ke Anda."),
  t("manager_switch_division", "team", ["changes"], "Changes which department's manager answers in this chat.", "Mengganti manager bagian mana yang menjawab di chat ini."),
  t("guide", "other", ["reads"], "Reads the app's built-in manual and the current state of this project's manager and helpers.", "Membaca panduan bawaan aplikasi dan keadaan manager serta helper proyek ini saat ini."),
  t("sleep", "protection", ["reads", "changes", "sends"], "Checks or switches night mode: work goes on, and what needs your yes waits. You may get Telegram.", "Memeriksa atau mengatur mode tidur: kerja berlanjut, yang perlu izin Anda menunggu. Bisa ke Telegram."),

  t("central_delegate", "team", ["changes"], "Hands your request to the manager of a project, starting that manager if none is running.", "Meneruskan permintaan Anda ke manager suatu proyek, dan menjalankannya bila belum ada."),
  t("central_overview", "team", ["reads"], "Shows every project on this computer: its manager, open tasks and latest reports.", "Menampilkan semua proyek di komputer ini: manager, tugas terbuka, dan laporan terbarunya."),
  t("central_report", "team", ["changes"], "Tells the Central manager that work is done, or asks it something, or warns of a problem.", "Melapor ke manager pusat bahwa pekerjaan selesai, bertanya, atau memberi tahu ada masalah."),

  t("feedback_send", "communication", ["sends"], "Sends a bug, idea or question to the makers of this app, with secrets and names removed.", "Mengirim masalah, ide, atau pertanyaan ke pembuat aplikasi, tanpa data rahasia dan nama."),
  t("telegram_photo", "communication", ["sends"], "Sends you a screenshot or picture on Telegram.", "Mengirim screenshot atau gambar kepada Anda lewat Telegram."),
  t("telegram_video", "communication", ["sends"], "Sends you a screen recording or animation on Telegram.", "Mengirim rekaman layar atau animasi kepada Anda lewat Telegram."),
  t("telegram_send", "communication", ["sends"], "Sends you a short message on Telegram.", "Mengirim pesan singkat kepada Anda lewat Telegram."),

  t("terminal_list", "commands", ["reads"], "Shows the command windows of this project and who opened each.", "Menampilkan jendela perintah proyek ini dan siapa yang membukanya."),
  t("terminal_read", "commands", ["reads"], "Reads the latest text in a command window of this project, yours included.", "Membaca teks terbaru di jendela perintah proyek ini, termasuk milik Anda."),
  t("terminal_open", "commands", ["changes"], "Opens a new command window for the manager, which you can watch and type in.", "Membuka jendela perintah baru untuk manager, yang bisa Anda pantau dan ketik."),
  t("terminal_run", "commands", ["changes", "sends", "permanent"], "Runs a command in the manager's own window. It can change or delete things and go online.", "Menjalankan perintah di jendela milik manager. Bisa mengubah, menghapus, dan memakai internet."),
  t("terminal_suggest", "commands", ["changes"], "Suggests a command for you to run. Nothing is typed until you choose it.", "Menyarankan perintah untuk Anda jalankan. Tidak ada yang diketik sebelum Anda memilihnya."),
  t("terminal_interrupt", "commands", ["changes"], "Stops the command running in a window of this project, also in one of yours.", "Menghentikan perintah yang berjalan di jendela proyek ini, juga di jendela milik Anda."),
  t("terminal_rename", "commands", ["changes"], "Renames a command window the manager opened.", "Mengganti nama jendela perintah yang dibuka manager."),

  t("browser_page", "web", ["reads", "changes", "sends", "permanent"], "Reads, scrolls, clicks and types on a web page in the manager's browser. Risky clicks wait for you.", "Membaca, menggulir, mengklik, mengetik di halaman web pada browser manager. Klik berisiko menunggu Anda."),

  t("speak", "voice", ["changes", "sends"], "Reads text aloud when you ask, or turns spoken replies on or off.", "Membacakan teks dengan suara saat Anda minta, atau menyalakan dan mematikan jawaban bersuara."),
  t("voice_samples", "voice", ["sends"], "Plays numbered samples of the voices so you can pick one.", "Memutar contoh suara bernomor agar Anda bisa memilih."),
  t("voice_use", "voice", ["changes"], "Saves the voice you picked as the manager's voice.", "Menyimpan suara pilihan Anda sebagai suara manager."),

  t("node_report", "devices", ["changes", "sends"], "Sends a report from this computer to the manager on your main computer.", "Mengirim laporan dari komputer ini ke manager di komputer utama Anda."),
  t("peer_contacts", "devices", ["reads"], "Shows the linked devices, their projects and managers.", "Menampilkan perangkat yang terhubung beserta proyek dan managernya."),
  t("peer_find", "devices", ["reads", "sends"], "Looks for a manager here or on a linked device, asking those devices for their list.", "Mencari manager di sini atau di perangkat terhubung, dengan meminta list dari perangkat itu."),
  t("peer_call", "devices", ["sends"], "Checks that a manager on another device is the right one, without waking it.", "Memastikan manager di perangkat lain adalah yang dimaksud, tanpa membangunkannya."),
  t("peer_open", "devices", ["changes", "sends"], "Starts a conversation with other managers, here or elsewhere, and sends the first message.", "Memulai percakapan dengan manager lain, di sini atau di perangkat lain, dan mengirim pesan pertama."),
  t("peer_send", "devices", ["changes", "sends"], "Writes a message in a conversation with another manager.", "Menulis pesan dalam percakapan dengan manager lain."),
  t("peer_ask_owner", "devices", ["changes"], "Puts a request from another device before you as a yes or no card.", "Menampilkan permintaan dari perangkat lain kepada Anda sebagai pilihan ya atau tidak."),
  t("peer_read", "devices", ["reads"], "Reads the conversations between managers and marks new messages as read.", "Membaca percakapan antar manager dan menandai pesan baru sebagai sudah dibaca."),
];
