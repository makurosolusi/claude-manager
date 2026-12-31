// The words of the Inbox (list, page, conversation, request, New message, People). Names and texts from other devices are not here.
import { words } from "../../lang/lang.ts";

export const LIST_SAY = words(
  {
    all: "All", needs: "Needs you", friends: "Friends", recent: "Recent", inMessages: "In messages", conversations: "Conversations",
    replying: "Replying…", reading: "Reading…", paused: "Paused", stopped: "Stopped", names: (list: readonly string[]) => list.join(" and "), notAnswered: "Not answered", waiting: "Waiting",
    asks: (what: string) => `Asks: ${what}`, readsLater: "Reads it when it is done", sentFile: "sent a file", noMessages: "No messages yet", you: "You",
    members: (n: number) => `${n} ${n === 1 ? "member" : "members"}`, friendMessage: "A friend's message", yourBot: "Your bot",
    private: "Private: your managers don't see this", muted: "Muted", unread: (n: number) => `${n} unread`,
    filter: "Filter conversations", search: "Search conversations and messages", searchShort: "Search",
    noHit: "No message holds that text.", found: "Messages found", conversation: "Conversation", searchMessages: "search the messages",
    noName: "No name matches.", nothingNeeds: "Nothing needs you.", nothingHere: "Nothing here.", noConversations: "No conversations yet.",
  },
  {
    all: "Semua", needs: "Perlu Anda", friends: "Teman", recent: "Terbaru", inMessages: "Di dalam pesan", conversations: "Percakapan",
    replying: "Membalas…", reading: "Membaca…", paused: "Dijeda", stopped: "Berhenti", names: (list) => list.join(" dan "), notAnswered: "Belum dijawab", waiting: "Menunggu",
    asks: (what) => `Meminta: ${what}`, readsLater: "Dibaca setelah selesai bekerja", sentFile: "mengirim file", noMessages: "Belum ada pesan", you: "Anda",
    members: (n) => `${n} anggota`, friendMessage: "Pesan dari teman", yourBot: "Bot Anda",
    private: "Pribadi: manager Anda tidak melihat ini", muted: "Disenyapkan", unread: (n) => `${n} belum dibaca`,
    filter: "Saring percakapan", search: "Cari percakapan dan pesan", searchShort: "Cari",
    noHit: "Tidak ada pesan yang berisi teks itu.", found: "Pesan yang ditemukan", conversation: "Percakapan", searchMessages: "mencari di pesan",
    noName: "Tidak ada nama yang cocok.", nothingNeeds: "Tidak ada yang perlu Anda.", nothingHere: "Belum ada apa-apa di sini.", noConversations: "Belum ada percakapan.",
  },
);

/** A talk between managers on the People card. */
export const TALK_SAY = words(
  {
    people: "Talks with people", between: (count: number, names: string) => `Talk ${count > 1 ? "between" : "with"} ${names}`, label: "Talks between managers",
    going: "still going", stopped: "stopped", goOn: "stopped. Continue?", waits: "waits for your answer", notAnswered: "not answered", gone: "no longer here",
    older: (n: number) => `${n} older ${n === 1 ? "talk" : "talks"}`,
  },
  {
    people: "Obrolan dengan orang", between: (count, names) => `Obrolan ${count > 1 ? "antara" : "dengan"} ${names}`, label: "Obrolan antar manager",
    going: "masih berjalan", stopped: "berhenti", goOn: "berhenti. Lanjutkan?", waits: "menunggu jawaban Anda", notAnswered: "belum dijawab", gone: "sudah tidak ada",
    older: (n) => `${n} obrolan lama`,
  },
);

export const PAGE_SAY = words(
  {
    needYou: (n: number) => (n === 1 ? "1 needs you" : `${n} need you`), needs: "Needs you", seeAll: (n: number) => `See all ${n}`,
    noPeople: "No people yet", noPeopleLine: "Send someone a code. Once they join, you can write to each other.", connect: "Connect someone", haveCode: "I have a code",
    allClear: "Nothing needs you", allClearLine: "Choose a conversation, or write to someone.", newMessage: "New message", newMessageKey: "New message (N)",
    chooseChat: "Choose a chat", chooseChatLine: "Only you and the other person. Your managers don't see it.", people: "People", loading: "Loading the inbox…",
    conversation: "Conversation", tryAgain: "Try again", load: "load the inbox", read: (what: string) => `read ${what}`, noAnswer: "it did not answer",
    conversationsPart: "conversations", reviewPart: "messages waiting for review",
  },
  {
    needYou: (n) => `${n} perlu Anda`, needs: "Perlu Anda", seeAll: (n) => `Lihat semua ${n}`,
    noPeople: "Belum ada orang", noPeopleLine: "Kirim kode ke seseorang. Setelah dia bergabung, kalian bisa saling menulis.", connect: "Hubungkan seseorang", haveCode: "Saya punya kode",
    allClear: "Tidak ada yang perlu Anda", allClearLine: "Pilih percakapan, atau tulis ke seseorang.", newMessage: "Pesan baru", newMessageKey: "Pesan baru (N)",
    chooseChat: "Pilih chat", chooseChatLine: "Hanya Anda dan dia. Manager Anda tidak melihatnya.", people: "Orang", loading: "Memuat Inbox…",
    conversation: "Percakapan", tryAgain: "Coba lagi", load: "memuat Inbox", read: (what) => `membaca ${what}`, noAnswer: "tidak ada jawaban",
    conversationsPart: "percakapan", reviewPart: "pesan yang menunggu diperiksa",
  },
);

export const REQUEST_SAY = words(
  {
    ownWords: (from: string) => `${from}'s own words`, onlyFile: "No text, only a file.", hidden: "Hidden characters found. Each one is shown as its code, like ⟨U+202E⟩.",
    attached: (file: string) => `Attached: ${file}. The manager doesn't get the file.`, noText: "The text is not stored on this device, so you can only decline.",
    gone: "The manager it was written to is not here any more.", readAll: "Read it all", open: "Open", doIt: "Do it", no: "Decline", otherManager: "Another manager",
    anotherName: "Another manager", more: "More answers", otherPick: "Another manager…", block: "Block", pick: "Pick a manager", give: "Give it to them",
    asks: (from: string, ask: string) => `${from} asks: ${ask}`, blockTitle: (from: string) => `Block ${from}?`,
    blockBody: "They can no longer reach you, and their other waiting messages are turned away. You can unblock them later.",
  },
  {
    ownWords: (from) => `Kata-kata asli ${from}`, onlyFile: "Tanpa teks, hanya file.", hidden: "Ada karakter tersembunyi. Tiap karakter ditampilkan sebagai kodenya, misalnya ⟨U+202E⟩.",
    attached: (file) => `Lampiran: ${file}. Manager tidak menerima filenya.`, noText: "Teksnya tidak disimpan di perangkat ini, jadi Anda hanya bisa menolak.",
    gone: "Manager yang dituju sudah tidak ada di sini.", readAll: "Baca semua", open: "Buka", doIt: "Kerjakan", no: "Tolak", otherManager: "Manager lain",
    anotherName: "Manager lain", more: "Jawaban lain", otherPick: "Manager lain…", block: "Blokir", pick: "Pilih manager", give: "Berikan ke dia",
    asks: (from, ask) => `${from} meminta: ${ask}`, blockTitle: (from) => `Blokir ${from}?`,
    blockBody: "Dia tidak bisa menghubungi Anda lagi, dan pesannya yang lain yang masih menunggu ditolak. Blokir bisa dibuka lagi nanti.",
  },
);

export const COMPOSER_SAY = words(
  {
    send: "Send", sendWhat: "send the message", attach: (name: string) => `attach ${name}`, firstOf: (to: string) => `First message of a new topic to ${to}`,
    write: (to: string) => `Write to ${to}`, newTopic: "New topic", cancel: "Cancel", remove: (name: string) => `Remove ${name}`,
    attachFile: "Attach a file", attachKinds: "Attach a file (png, jpg, txt, md or json)",
  },
  {
    send: "Kirim", sendWhat: "mengirim pesan", attach: (name) => `melampirkan ${name}`, firstOf: (to) => `Pesan pertama topik baru untuk ${to}`,
    write: (to) => `Tulis ke ${to}`, newTopic: "Topik baru", cancel: "Tidak jadi", remove: (name) => `Hapus ${name}`,
    attachFile: "Lampirkan file", attachKinds: "Lampirkan file (png, jpg, txt, md, atau json)",
  },
);

export const NEW_SAY = words(
  {
    groups: { People: "People", "My devices": "My devices", "Their managers": "Their managers", "My managers": "My managers" },
    open: (name: string) => `Open ${name}`, newTopicWith: (name: string) => `New topic with ${name}`, newTopic: "New topic", cannot: "Can't be written to",
    openPeople: "Open People", openPeopleFor: (name: string) => `Open People for ${name}`, to: "To", messageTo: (name: string) => `Message to ${name}`,
    writeTo: (name: string) => `Write to ${name}…`, sending: "Sending…", send: "Send", sendTo: (name: string) => `send the message to ${name}`,
    loadWho: "load who you can write to", back: "Back", newMessage: "New message", search: "Search people and managers", tryAgain: "Try again",
    loading: "Loading…", noPeople: "No people yet.", connect: "Connect someone", nobody: "Nobody by that name.",
  },
  {
    groups: { People: "Orang", "My devices": "Perangkat saya", "Their managers": "Manager mereka", "My managers": "Manager saya" },
    open: (name) => `Buka ${name}`, newTopicWith: (name) => `Topik baru dengan ${name}`, newTopic: "Topik baru", cannot: "Belum bisa ditulisi",
    openPeople: "Buka Orang", openPeopleFor: (name) => `Buka Orang untuk ${name}`, to: "Kepada", messageTo: (name) => `Pesan untuk ${name}`,
    writeTo: (name) => `Tulis ke ${name}…`, sending: "Mengirim…", send: "Kirim", sendTo: (name) => `mengirim pesan ke ${name}`,
    loadWho: "memuat siapa yang bisa ditulisi", back: "Kembali", newMessage: "Pesan baru", search: "Cari orang dan manager", tryAgain: "Coba lagi",
    loading: "Memuat…", noPeople: "Belum ada orang.", connect: "Hubungkan seseorang", nobody: "Tidak ada yang bernama itu.",
  },
);

export const THREAD_SAY = words(
  {
    unknownDevice: "Unknown device", conversation: "Conversation", computerOf: (d: string) => `${d}'s computer`, with: (name: string) => `Conversation with ${name}`,
    back: "Back to the list", backShort: "Back", blocked: "Blocked", block: "Block", options: "Conversation options", muteHint: "Muting works on your computer.",
    newTopic: "New topic", loading: "Loading…", loadWhat: "load this conversation", resume: "resume messages", turnOn: "turn their messages on",
    mute: "change the mute", thatManager: "That manager", blockThem: "block them", blockTitle: (name: string) => `Block ${name}?`,
    blockBody: "They can no longer reach you, and their waiting messages are turned away. You can unblock them later.",
    another: "Another manager",
  },
  {
    unknownDevice: "Perangkat tidak dikenal", conversation: "Percakapan", computerOf: (d) => `komputer ${d}`, with: (name) => `Percakapan dengan ${name}`,
    back: "Kembali ke list", backShort: "Kembali", blocked: "Diblokir", block: "Blokir", options: "Pilihan percakapan", muteHint: "Senyapkan hanya bisa di komputer Anda.",
    newTopic: "Topik baru", loading: "Memuat…", loadWhat: "memuat percakapan ini", resume: "melanjutkan pesan", turnOn: "menyalakan pesannya",
    mute: "mengubah senyap", thatManager: "Manager itu", blockThem: "memblokirnya", blockTitle: (name) => `Blokir ${name}?`,
    blockBody: "Dia tidak bisa menghubungi Anda lagi, dan pesannya yang masih menunggu ditolak. Blokir bisa dibuka lagi nanti.",
    another: "Manager lain",
  },
);

/** The sentences of lib/inbox.thread.view.ts. */
export const STATE_SAY = words(
  {
    phoneHint: "This works on your computer.", turnOn: "Turn on", yourManager: "Your manager", resume: "Resume", goOn: "Let them go on", letIn: "Let it in now",
    contactOff: (n: string) => `Messages from ${n} are off.`, ownOff: (n: string) => `Messages from ${n} don't go straight to your managers.`,
    talkOff: "Messages between your managers and friends are off.", directOff: "Messages from other devices don't go straight to your managers.",
    expiry: (d: number) => `A request waits ${d} day${d === 1 ? "" : "s"} for you, then it expires.`, useDays: (d: number) => `Use ${d} days`,
    managerOff: (n: string) => `Messages for ${n} are off.`, stopAll: "All messages are stopped.", off: (d: string) => `Messages from ${d} are off.`,
    hidden: (d: string, who: string) => `Messages from ${d} don't reach ${who}. Check what ${d} can see in Inbox › People.`,
    loopGo: (who: string, other: string, n: number) => `${who} and ${other} wrote ${n} messages without you.`,
    loop: (who: string, other: string, n: number) => `${who} and ${other} wrote ${n} messages without you. Write something and they go on.`,
    day: (d: string, time: string | null) => `${d}'s device wrote a lot today. The rest goes in ${time ? `at ${time}` : "later"}.`,
    next: (who: string, time: string) => `${who} takes the next messages at ${time}.`, busy: (who: string) => `${who} is working. It reads this when it is done.`,
    terminal: (who: string) => `${who} runs in a terminal, so an automatic reply went out.`, budget: (who: string) => `${who} is paused by its budget. It reads this when it goes on.`,
    isReading: (who: string) => `${who} is reading…`, readBy: (who: string) => `Read by ${who}.`,
    failed: (who: string, reads: boolean) => `${who} couldn't ${reads ? "read it" : "reply"}. Write back yourself.`, noAnswer: "No answer went out. Write back yourself.",
    unable: (who: string) => `${who} can't read messages now. It tries again by itself.`, later: (who: string) => `${who} reads this when it is done.`,
    waitingSend: (retry: number | undefined) => (retry ? `Waiting to send (retry ${retry})` : "Waiting to send"), needsNewer: "Needs 3.28+ on their side",
    sent: "sent", delivered: "delivered", review: "In review", read: "Read", declined: "Declined", notDelivered: (why: string | undefined) => (why ? `Not delivered: ${why}` : "Not delivered"),
    onIt: (m: string) => `${m} is on it.`, saidNo: "You declined.", expired: "Expired. Nothing ran.", alreadyExpired: "This request already expired. Nothing ran.",
    decided: "This was already decided.", notRead: (m: string) => `${m} isn't running here, so it has not read the message yet.`,
    notStarted: (m: string) => `${m} isn't running here, so nothing has started yet.`,
    verb: { message: "let it in", forward: "say yes", redirect: "give it to that manager", reject: "decline", "reject-block": "block them" },
  },
  {
    phoneHint: "Ini bisa dilakukan di komputer Anda.", turnOn: "Nyalakan", yourManager: "Manager Anda", resume: "Lanjutkan", goOn: "Biarkan lanjut", letIn: "Masukkan sekarang",
    contactOff: (n) => `Pesan dari ${n} dimatikan.`, ownOff: (n) => `Pesan dari ${n} tidak langsung ke manager Anda.`,
    talkOff: "Pesan antara manager Anda dan teman dimatikan.", directOff: "Pesan dari perangkat lain tidak langsung ke manager Anda.",
    expiry: (d) => `Permintaan menunggu Anda ${d} hari, lalu kedaluwarsa.`, useDays: (d) => `Pakai ${d} hari`,
    managerOff: (n) => `Pesan untuk ${n} dimatikan.`, stopAll: "Semua pesan dihentikan.", off: (d) => `Pesan dari ${d} dimatikan.`,
    hidden: (d, who) => `Pesan dari ${d} tidak sampai ke ${who}. Cek apa yang bisa dilihat ${d} di Inbox › Orang.`,
    loopGo: (who, other, n) => `${who} dan ${other} sudah saling kirim ${n} pesan tanpa Anda.`,
    loop: (who, other, n) => `${who} dan ${other} sudah saling kirim ${n} pesan tanpa Anda. Tulis sesuatu, lalu mereka lanjut.`,
    day: (d, time) => `Perangkat ${d} banyak mengirim hari ini. Sisanya masuk ${time ? `pukul ${time}` : "nanti"}.`,
    next: (who, time) => `${who} menerima pesan berikutnya pukul ${time}.`, busy: (who) => `${who} sedang bekerja. Pesan ini dibaca setelah selesai.`,
    terminal: (who) => `${who} berjalan di terminal, jadi balasan otomatis yang dikirim.`, budget: (who) => `${who} dijeda oleh budget. Pesan ini dibaca setelah lanjut.`,
    isReading: (who) => `${who} sedang membaca…`, readBy: (who) => `Sudah dibaca ${who}.`,
    failed: (who, reads) => `${who} gagal ${reads ? "membacanya" : "membalas"}. Balas sendiri.`, noAnswer: "Tidak ada jawaban terkirim. Balas sendiri.",
    unable: (who) => `${who} belum bisa membaca pesan. Dicoba lagi otomatis.`, later: (who) => `${who} membaca ini setelah selesai.`,
    waitingSend: (retry) => (retry ? `Menunggu dikirim (percobaan ${retry})` : "Menunggu dikirim"), needsNewer: "Perlu 3.28+ di perangkat mereka",
    sent: "terkirim", delivered: "sampai", review: "Diperiksa", read: "Dibaca", declined: "Ditolak", notDelivered: (why) => (why ? `Tidak terkirim: ${why}` : "Tidak terkirim"),
    onIt: (m) => `${m} sedang mengerjakan.`, saidNo: "Anda menolaknya.", expired: "Kedaluwarsa. Tidak ada yang dijalankan.", alreadyExpired: "Permintaan ini sudah kedaluwarsa. Tidak ada yang dijalankan.",
    decided: "Ini sudah diputuskan.", notRead: (m) => `${m} tidak berjalan di sini, jadi pesannya belum dibaca.`,
    notStarted: (m) => `${m} tidak berjalan di sini, jadi belum ada yang dikerjakan.`,
    verb: { message: "memasukkannya", forward: "menyetujuinya", redirect: "memberikannya ke manager itu", reject: "menolaknya", "reject-block": "memblokirnya" },
  },
);

export const PEOPLE_SAY = words(
  {
    directOff: "What they write to your managers waits for you", managersOf: (of: string) => `Managers of ${of}`, writeManager: (m: string, p: string) => `Write to ${m}, manager in ${p}`,
    more: (n: number) => `${n} more`, detailsOf: (n: string) => `Details of ${n}`, details: "Details", unblockName: (n: string) => `Unblock ${n}`, unblock: "Unblock",
    writeName: (n: string) => `Write to ${n}`, write: "Write", firstRun: "Send someone a code. Once they join, you can write to each other.", justJoined: "Just joined",
    accept: "Accept", acceptName: (n: string) => `Accept ${n}`, decline: "Decline", declineName: (n: string) => `Decline ${n}`, friends: "Friends", myDevices: "My devices",
    thisComputer: "This computer", tagLine: (tag: string) => `#${tag} · its name and what others see`, detailsMe: "Details of this computer",
    load: "load people", invite: "make an invite", ask: "ask the devices", stale: (n: number) => `${n} device(s) did not answer: they may be offline.`,
    people: "People", description: "Friends, your devices and this computer.", tryAgain: "Try again", back: "Back to people", useCode: "To use a code, open this page on your computer.",
    accepting: "accept this device", declining: "decline this device", unblocking: "unblock this device", cancelling: "cancel this invite",
    makeCode: "Make a code", making: "Making a code…", loading: "Loading people…", asking: "Asking them…", refresh: "Refresh their managers",
  },
  {
    directOff: "Yang dia tulis ke manager Anda menunggu Anda", managersOf: (of) => `Manager milik ${of}`, writeManager: (m, p) => `Tulis ke ${m}, manager di ${p}`,
    more: (n) => `${n} lagi`, detailsOf: (n) => `Rincian ${n}`, details: "Rincian", unblockName: (n) => `Buka blokir ${n}`, unblock: "Buka blokir",
    writeName: (n) => `Tulis ke ${n}`, write: "Tulis", firstRun: "Kirim kode ke seseorang. Setelah dia bergabung, kalian bisa saling menulis.", justJoined: "Baru bergabung",
    accept: "Terima", acceptName: (n) => `Terima ${n}`, decline: "Tolak", declineName: (n) => `Tolak ${n}`, friends: "Teman", myDevices: "Perangkat saya",
    thisComputer: "Komputer ini", tagLine: (tag) => `#${tag} · namanya dan apa yang dilihat orang lain`, detailsMe: "Rincian komputer ini",
    load: "memuat list orang",invite: "membuat undangan", ask: "menanyakan perangkat", stale: (n) => `${n} perangkat tidak menjawab: mungkin sedang offline.`,
    people: "Orang", description: "Teman, perangkat Anda, dan komputer ini.", tryAgain: "Coba lagi", back: "Kembali ke list orang",useCode: "Untuk memakai kode, buka halaman ini di komputer Anda.",
    accepting: "menerima perangkat ini", declining: "menolak perangkat ini", unblocking: "membuka blokir perangkat ini", cancelling: "membatalkan undangan ini",
    makeCode: "Buat kode", making: "Membuat kode…", loading: "Memuat list orang…",asking: "Menanyakan…", refresh: "Muat ulang manager mereka",
  },
);

export const REPORTS_SAY = words(
  {
    status: { new: "New", claimed: "Taken", done: "Done" }, noProject: "no project", loadFeedback: (why: string) => `Couldn't load feedback. ${why}`, loading: "Loading…",
    loadInbox: (why: string) => `Couldn't load the inbox. ${why}`, none: "No reports here.", reports: "Feedback reports", report: "Report", back: "Back",
    hidden: "This report is not in the list under this status.", choose: "Choose a report to read it.",
  },
  {
    status: { new: "Baru", claimed: "Diambil", done: "Selesai" }, noProject: "tanpa proyek",loadFeedback: (why) => `Feedback tidak bisa dimuat. ${why}`, loading: "Memuat…",
    loadInbox: (why) => `Inbox tidak bisa dimuat. ${why}`, none: "Belum ada laporan.", reports: "Laporan feedback", report: "Laporan", back: "Kembali",
    hidden: "Laporan ini tidak ada di list dengan status ini.", choose: "Pilih laporan untuk membacanya.",
  },
);
