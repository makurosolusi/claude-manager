import { words } from "../../lang/lang.ts";

/**
 * The words of connecting computers and people (peers.* components). Names, project names and messages from other devices are shown as
 * they came. A permission says exactly what it allows.
 */
export const PEERS_SAY = words(
  {
    // ways to connect
    connectSomeone: "Connect someone", haveCode: "I have a code", myComputer: "Another computer of mine", connectComputer: "Connect a computer",
    // files in a conversation
    badKind: "only png, jpg, txt, md and json files can be sent", tooBig: (kib: number) => `a file holds at most ${kib} KiB`,
    notHash: "not a file hash", goneFile: "no longer stored here", answered: (status: number) => `the dashboard answered ${status}`, tooLarge: "too large",
    cantShow: "can't be shown", loading: "Loading…",
    notLinked: "Not linked yet",
    // one contact
    changePerms: "change what this device may do", yourDevice: "Your device", friend: "Friend", waitsAccept: (kind: string) => `${kind} · waits for your Accept`,
    via: (name: string) => `via ${name}`, request: "Request", joinedInvite: "This device joined with your invite. What it sends is kept unopened until you accept.",
    acceptIt: "accept this device", accept: "Accept", declineIt: "decline this device", decline: "Decline", messages: "Messages", messagesOn: "turn their messages on",
    notifications: "Notifications", muteIt: "mute this device", mutedMeans: "Muted: no sound and no Telegram. Its requests still wait for you in the Inbox.",
    canSee: (name: string) => `What ${name} can see`, seeProjects: "See my projects", noProjects: "This device has no projects with managers yet.",
    hiddenAll: (project: string) => `${project} (hidden from everyone)`, managers: "Managers", blockedNothing: "Blocked: nothing from this device reaches you.",
    danger: "Danger zone", blockMeans: "Block: nothing they write reaches you, and their waiting messages are turned away. You can unblock them later.",
    blockIt: "block this device", unblockIt: "unblock this device", block: "Block", unblock: "Unblock", unlinkIt: "unlink this device",
    unlinkSure: "Unlink for sure", keep: "Keep", unlink: "Unlink", unlinkMeans: (name: string) => `Unlinking removes ${name} here. It needs a new invite to link again.`,
    // open invites
    pending: (n: number) => `Pending invites (${n})`, friendEnds: (at: string) => `Friend · ends ${at}`, showQr: "Show QR", hideQr: "Hide QR",
    cancelInvite: (at: string) => `Cancel the invite that ends ${at}`, cancel: "Cancel",
    autoOpen: (n: number) => `Also open: ${n} automatic invite${n === 1 ? "" : "s"} that link your own devices.`,
    // making and using a code
    tell: (link: string, mine: boolean) =>
      `${mine ? "On the other computer, open" : "Write to me in claude-manager: open"} Inbox, People, choose "I have a code"${mine ? ', tick "This is one of my devices"' : ""} and paste this:\n\n${link}`,
    copiedMine: "Copied. Paste it on the other computer.", copiedFriend: "Copied. Send it to them in any chat.",
    noCopy: "This browser did not copy it. Select the code and copy it yourself.", noShare: "This browser did not share it. Copy it instead.",
    qrLabel: "Invite code as a QR code", copyInvite: "Copy invite", shareInvite: "Share invite", tomorrow: (at: string) => `${at} tomorrow`,
    joined: (name: string) => `${name} joined with your code.`, expired: "This code expired before anyone used it.", newCode: "Make a new code",
    waitingIt: "Waiting for it to join", waitingThem: "Waiting for them to join", onceUntil: (until: string) => `Works once, until ${until}. Your chat opens here as soon as they join.`,
    noCode: "There is no code in this text. Paste the whole message they sent you.", joinIt: "join with this code", joinTitle: "Join with a code",
    paste: "Paste the message they sent you. You are connected as soon as you paste it.", myDevice: "This is one of my devices",
    codeBox: "Message with the invite code", pasteHere: "Paste here", connecting: "Connecting…", tryAgain: "Try again", join: "Join",
    // this device
    changeSeen: "change what linked devices see", thisDevice: "This device", name: "Name", rename: "Rename", renameIt: "rename this device",
    deviceName: "Device name", save: "Save", hidden: "Hidden projects", hiddenFrom: "Hidden from every linked device", onComputer: "Change this on your computer.",
    noProjectsYet: "No projects with managers yet.",
    // their managers
    noneListed: "No managers listed yet.", call: "Call", callName: (name: string) => `Call ${name}`,
  },
  {
    connectSomeone: "Hubungkan seseorang", haveCode: "Saya punya kode", myComputer: "Komputer saya yang lain", connectComputer: "Hubungkan komputer",
    badKind: "hanya file png, jpg, txt, md, dan json yang bisa dikirim", tooBig: (kib) => `ukuran file paling besar ${kib} KiB`,
    notHash: "bukan hash file", goneFile: "tidak tersimpan lagi di sini", answered: (status) => `dashboard menjawab ${status}`, tooLarge: "terlalu besar",
    cantShow: "tidak bisa ditampilkan", loading: "Memuat…",
    notLinked: "Belum terhubung",
    changePerms: "mengubah apa yang boleh dilakukan perangkat ini", yourDevice: "Perangkat Anda", friend: "Teman", waitsAccept: (kind) => `${kind} · menunggu Anda terima`,
    via: (name) => `lewat ${name}`, request: "Permintaan", joinedInvite: "Perangkat ini bergabung lewat undangan Anda. Kirimannya disimpan tanpa dibuka sampai Anda terima.",
    acceptIt: "menerima perangkat ini", accept: "Terima", declineIt: "menolak perangkat ini", decline: "Tolak", messages: "Pesan", messagesOn: "menyalakan pesannya",
    notifications: "Notifikasi", muteIt: "menyenyapkan perangkat ini", mutedMeans: "Disenyapkan: tanpa suara dan tanpa Telegram. Permintaannya tetap menunggu Anda di Inbox.",
    canSee: (name) => `Yang bisa dilihat ${name}`, seeProjects: "Lihat proyek saya", noProjects: "Perangkat ini belum punya proyek dengan manager.",
    hiddenAll: (project) => `${project} (disembunyikan dari semua)`, managers: "Manager", blockedNothing: "Diblokir: tidak ada apa pun dari perangkat ini yang sampai ke Anda.",
    danger: "Zona berbahaya", blockMeans: "Blokir: tulisannya tidak sampai ke Anda, dan pesannya yang menunggu ditolak. Anda bisa membuka blokirnya nanti.",
    blockIt: "memblokir perangkat ini", unblockIt: "membuka blokir perangkat ini", block: "Blokir", unblock: "Buka blokir", unlinkIt: "memutuskan perangkat ini",
    unlinkSure: "Ya, putuskan", keep: "Tidak jadi", unlink: "Putuskan", unlinkMeans: (name) => `Memutuskan akan menghapus ${name} dari sini. Untuk terhubung lagi perlu undangan baru.`,
    pending: (n) => `Undangan menunggu (${n})`, friendEnds: (at) => `Teman · berakhir ${at}`, showQr: "Tampilkan QR", hideQr: "Sembunyikan QR",
    cancelInvite: (at) => `Batalkan undangan yang berakhir ${at}`, cancel: "Batalkan",
    autoOpen: (n) => `Juga terbuka: ${n} undangan otomatis yang menghubungkan perangkat Anda sendiri.`,
    tell: (link, mine) =>
      `${mine ? "Di komputer yang lain, buka" : "Kirimi saya pesan lewat claude-manager: buka"} Inbox, Orang, pilih "Saya punya kode"${mine ? ', centang "Ini salah satu perangkat saya"' : ""} lalu tempel ini:\n\n${link}`,
    copiedMine: "Tersalin. Tempel di komputer yang lain.", copiedFriend: "Tersalin. Kirim kepadanya lewat chat apa saja.",
    noCopy: "Browser ini tidak menyalinnya. Pilih kodenya lalu salin sendiri.", noShare: "Browser ini tidak membagikannya. Salin saja.",
    qrLabel: "Kode undangan sebagai kode QR", copyInvite: "Salin undangan", shareInvite: "Bagikan undangan", tomorrow: (at) => `${at} besok`,
    joined: (name) => `${name} bergabung dengan kode Anda.`, expired: "Kode ini kedaluwarsa sebelum ada yang memakainya.", newCode: "Buat kode baru",
    waitingIt: "Menunggu perangkat itu bergabung", waitingThem: "Menunggu dia bergabung", onceUntil: (until) => `Berlaku sekali, sampai ${until}. Chat Anda terbuka di sini begitu dia bergabung.`,
    noCode: "Tidak ada kode di teks ini. Tempel seluruh pesan yang dia kirim.", joinIt: "bergabung dengan kode ini", joinTitle: "Bergabung dengan kode",
    paste: "Tempel pesan yang dia kirim. Anda langsung terhubung begitu menempelnya.", myDevice: "Ini salah satu perangkat saya",
    codeBox: "Pesan berisi kode undangan", pasteHere: "Tempel di sini", connecting: "Menghubungkan…", tryAgain: "Coba lagi", join: "Gabung",
    changeSeen: "mengubah apa yang dilihat perangkat terhubung", thisDevice: "Perangkat ini", name: "Nama", rename: "Ganti nama", renameIt: "mengganti nama perangkat ini",
    deviceName: "Nama perangkat", save: "Simpan", hidden: "Proyek tersembunyi", hiddenFrom: "Disembunyikan dari semua perangkat terhubung", onComputer: "Ubah ini di komputer Anda.",
    noProjectsYet: "Belum ada proyek dengan manager.",
    noneListed: "Belum ada manager dalam list.", call: "Panggil", callName: (name) => `Panggil ${name}`,
  },
);
