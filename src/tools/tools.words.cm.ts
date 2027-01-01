import { entryOf } from "./tools.entry.ts";

const t = entryOf("cm", "mcp__cm__");

/** claude-manager's own tools: rules, team, memory, reminders, tasks and requests. */
export const CM_WORDS = [
  t("approve", "protection", ["changes", "sends"], "Puts a permission question before you, also on Telegram if set up, and passes your answer back.", "Menampilkan pertanyaan izin kepada Anda, juga di Telegram bila dipasang, lalu meneruskan jawaban Anda."),
  t("request_policy_change", "protection", ["changes", "sends"], "Asks you to change a protection rule. Nothing changes until you decide.", "Meminta Anda mengubah aturan perlindungan. Tidak ada yang berubah sebelum Anda memutuskan."),
  t("list_workers", "team", ["reads"], "Shows helpers running now or lately ended, and any you stopped or paused.", "Menampilkan helper yang sedang bekerja atau baru selesai, serta yang Anda hentikan atau jeda."),
  t("grant_worker", "protection", ["changes"], "Gives a kind of helper an extra permission for a while, within limits you allow the manager.", "Memberi suatu jenis helper izin tambahan untuk sementara, dalam batas yang Anda berikan ke manager."),
  t("record_decision", "protection", ["changes"], "Records how the manager answered a helper's need for permission: refused, did it itself, or asked you.", "Mencatat sikap manager atas permintaan izin helper: ditolak, dikerjakan sendiri, atau ditanyakan ke Anda."),
  t("revoke_grant", "protection", ["changes"], "Takes back an extra permission the manager gave to a kind of helper.", "Mencabut izin tambahan yang diberikan manager kepada suatu jenis helper."),
  t("list_grants", "protection", ["reads"], "Shows the extra permissions the manager gave that are still active.", "Menampilkan izin tambahan dari manager yang masih berlaku."),
  t("status", "team", ["reads"], "Shows whether helpers are still working or idle, and how full this chat's memory is.", "Menampilkan apakah helper masih bekerja atau diam, dan seberapa penuh ingatan chat ini."),
  t("chat_recall", "chat", ["reads"], "Searches what you and the manager said earlier in this chat.", "Mencari ucapan Anda dan manager sebelumnya dalam chat ini."),

  t("brain_list", "memory", ["reads"], "Shows the notes saved for this project and the rules for all projects.", "Menampilkan catatan untuk proyek ini dan aturan untuk semua proyek."),
  t("brain_search", "memory", ["reads"], "Searches the saved notes, and also this project's tasks and documents.", "Mencari di catatan tersimpan, juga di tugas dan dokumen proyek ini."),
  t("brain_recall", "memory", ["reads"], "Reads notes of your other projects on this computer, never of a private one.", "Membaca catatan proyek Anda yang lain di komputer ini, tidak pernah dari proyek privat."),
  t("brain_add", "memory", ["changes"], "Saves a new note. A note meant for all projects waits for your approval.", "Menyimpan catatan baru. Catatan untuk semua proyek menunggu persetujuan Anda."),
  t("brain_edit", "memory", ["changes"], "Rewrites a saved note. A change to a note for all projects waits for your approval.", "Menulis ulang catatan. Perubahan pada catatan untuk semua proyek menunggu persetujuan Anda."),
  t("brain_remove", "memory", ["changes", "permanent"], "Removes a note the manager wrote, or puts it away when a newer one replaces it.", "Menghapus catatan yang ditulis manager, atau menyimpannya ke arsip bila ada catatan penggantinya."),

  t("remind_add", "schedule", ["changes", "sends"], "Creates a reminder for later. It can also reach you on Telegram.", "Membuat pengingat untuk nanti. Pengingat bisa juga sampai ke Telegram Anda."),
  t("remind_list", "schedule", ["reads"], "Shows the reminders of this project and those for all projects.", "Menampilkan pengingat proyek ini dan pengingat untuk semua proyek."),
  t("remind_done", "schedule", ["changes"], "Marks a reminder as handled.", "Menandai pengingat sudah ditangani."),
  t("remind_remove", "schedule", ["changes", "permanent"], "Deletes a reminder the manager made itself. It cannot be brought back.", "Menghapus pengingat buatan manager sendiri. Tidak bisa dikembalikan."),
  t("remind_edit", "schedule", ["changes"], "Changes the text, time or project of a reminder that you did not write yourself.", "Mengubah isi, waktu, atau proyek pengingat yang bukan Anda tulis sendiri."),
  t("remind_snooze", "schedule", ["changes"], "Puts a reminder off until later.", "Menunda pengingat ke waktu lain."),
  t("remind_history", "schedule", ["reads"], "Shows what was changed on reminders in the past.", "Menampilkan riwayat perubahan pada pengingat."),

  t("job_report", "schedule", ["changes"], "Closes one run of a scheduled job as succeeded or failed, with a short summary.", "Menutup satu kali jalan pekerjaan terjadwal sebagai berhasil atau gagal, dengan ringkasan singkat."),
  t("job_add", "schedule", ["changes"], "Schedules something you asked for in your own words, or keeps it as a draft when something is missing.", "Menjadwalkan permintaan Anda dari kalimat Anda sendiri, atau menyimpannya sebagai draf bila ada yang kurang."),
  t("job_list", "schedule", ["reads"], "Shows this project's scheduled jobs: when each runs next and how the last run went.", "Menampilkan pekerjaan terjadwal proyek ini: kapan jalan lagi dan hasil terakhirnya."),
  t("tasks_close", "tasks", ["changes"], "Marks a task as finished or cancelled. You can open it again.", "Menandai tugas sebagai selesai atau batal. Anda bisa membukanya lagi."),
  t("proof_share", "tasks", ["changes"], "Shows you pictures, a video or sound of finished work as one card in the chat.", "Menampilkan gambar, video, atau suara hasil kerja sebagai satu kartu di chat."),
  t("requests_pending", "tasks", ["reads"], "Shows your messages that are not yet filed as tasks, and the open work with whose turn it is.", "Menampilkan pesan Anda yang belum dicatat sebagai tugas, serta pekerjaan terbuka dan giliran siapa."),
  t("request_decide", "tasks", ["changes"], "Records what the manager decided on your request or another open task, such as later or drop, and shows you why.", "Mencatat keputusan manager atas permintaan Anda atau tugas terbuka lain, misalnya ditunda atau dibatalkan, beserta alasannya."),
  t("request_file", "tasks", ["changes"], "Files your messages as a new task, adds them to an open task, or marks them as a question.", "Mencatat pesan Anda sebagai tugas baru, menambahkannya ke tugas terbuka, atau menandainya pertanyaan."),
  t("owner_question", "chat", ["reads", "changes", "sends"], "Keeps questions only you can answer: asks, lists or closes them. They may reach your phone.", "Mengelola pertanyaan yang hanya bisa Anda jawab: bertanya, melihat, menutup. Bisa sampai ke ponsel."),
];
