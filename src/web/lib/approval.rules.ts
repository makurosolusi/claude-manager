import { words, type Lang } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import type { Word } from "./approval.shell.ts";
import { VERB, type Verb } from "./approval.codes.ts";

// What one command does, in words. A rule answers only for the exact forms it knows and says null for everything else,
// so an odd flag or a variable where it matters ends in the neutral card, never in a guess.
// Every sentence is made in both languages: `say` (English) is also what answer.risk.ts reads, `id` is only drawn.

/** What one step does. `verb` is the button, a code (approval.sentence.ts draws it). `rank` orders steps by what they can cost; `final` cannot be undone. */
export interface Act { say: string; id: string; verb: Verb;rank: number; final: boolean }
/** An act; `silent` (nothing worth a word: `cd`, `echo`); null = not known. */
export type Said = Act | "silent" | null;
/** The steps around it. `github`: another step uses GitHub's own tool. `moved`: a step before it changed the folder; `far`: to one whose name must not be hidden, or not known. */
export interface Around { piped: boolean; github: boolean; moved?: "near" | "far" }

/** Where the `cd`s among `steps` lead, after what came before. */
export function movedBy(steps: readonly { words: readonly Word[] }[], before?: Around["moved"]): Around["moved"] {
  return steps.filter((s) => s.words[0]?.text === "cd").reduce<Around["moved"]>((_, { words: [, to] }) =>
    !to || to.dynamic || to.glob || /^(-|~\/?|\/[^/]*\/?)$|(^|\/)\.\.(\/|$)/.test(to.text) ? "far" : "near", before);
}

const SAY = words(
  {
    theFile: (name: string) => `the file ${name}`, theFolder: (path: string) => `the folder ${path}`, files: "files", countFiles: (n: number) => `${n} files`,
    filesOrFolders: "files or folders", countFilesOrFolders: (n: number) => `${n} files or folders`,
    everythingComputer: "everything on this computer", homeFolder: "a whole home folder", everythingHere: "everything in the current folder",
    readFiles: "Read files", readSecret: (what: string) => `Read ${what}, which may hold secrets`, read: (what: string) => `Read ${what}`,
    del: (what: string) => `Delete ${what}`,
    sharedRepo: "the shared repository", sharedRepoNamed: (remote: string) => `the shared repository (${remote})`,
    delRefs: (place: string) => `Delete branches or tags on ${place}`, replaceHistory: (place: string) => `Replace the history on ${place}`,
    sendCommits: (place: string) => `Send commits to ${place}`, sendCommitsTags: (place: string) => `Send commits and tags to ${place}`,
    lookHistory: "Look at the project's history or changes", markForCommit: "Mark changes for the next commit", changeLastCommit: "Change the last commit",
    saveCommit: "Save the changes as a commit", fetch: "Get the newest commits, without changing files", pull: "Bring the newest commits into this folder",
    clone: "Download a copy of a repository", merge: "Merge another branch into this one", startBranch: (b: string) => `Start the branch ${b}`, switchBranch: (b: string) => `Switch to the branch ${b}`,
    throwAway: "Throw away changes that are not committed", unmark: "Unmark changes for the next commit", resetHard: "Go back to a saved state and throw away what changed since",
    cleanAll: "Delete every file git does not know", stash: "Set the open changes aside", stashLook: "Look at changes set aside", stashDrop: "Delete changes set aside", stashPop: "Bring back the changes set aside",
    delTag: "Delete a tag", markVersion: (b: string) => `Mark this version as ${b}`, delBranch: (b: string) => `Delete the branch ${b}`, delBranches: "Delete branches", makeBranch: (b: string) => `Make the branch ${b}`,
    lookGithub: "Look at the project on GitHub", draftRelease: "Make a draft of a release on GitHub", publishRelease: "Publish a release", delRelease: "Delete a release on GitHub",
    delRepo: "Delete a whole repository on GitHub", openPr: "Open a pull request on GitHub", mergePr: "Merge a pull request on GitHub", closeRequest: "Close a request on GitHub",
    writeGithub: "Write on GitHub, where others see it", startJob: "Start a job on GitHub",
    projectScript: "the project's script", theScript: "the script", makeTask: "the project's make task",
    runNamed: (kind: string, name: string) => `Run ${kind} ${name}`, run: (kind: string) => `Run ${kind}`,
    publishPackage: "Publish a package for everyone", runTests: "Run the project's tests", wholeComputer: " for the whole computer",
    installProject: (place: string) => `Install the project's packages${place}`,
    installOne: (name: string, place: string) => `Install the package ${name}${place}`, installMany: (n: number, place: string) => `Install ${n} packages${place}`,
    removeOne: (name: string, place: string) => `Remove the package ${name}${place}`, removeMany: (n: number, place: string) => `Remove ${n} packages${place}`,
    pageHere: "a page on this computer", askDelete: (place: string) => `Ask ${place} to delete something`, sendData: (place: string) => `Send data to ${place}`,
    download: (place: string) => `Download a file from ${place}`, getPage: (place: string) => `Get a page from ${place}`,
    searchSecret: "Search files that may hold secrets", write: (what: string) => `Write ${what}`, lookFolder: "Look at what is in a folder", lookComputer: "Look at the state of this computer",
    searchFiles: "Search the files", delFound: "Delete every file it finds", removeEmpty: "Remove empty folders", toTrash: "Move files to the trash",
    makeFolder: (name: string) => `Make the folder ${name}`, makeFolders: "Make folders", make: (what: string) => `Make ${what}`,
    copySecret: "Copy files that may hold secrets", copy: "Copy files", move: "Move or rename files", chmod: "Change who may use files", edit: (what: string) => `Edit ${what}`,
    typeCheck: "Check the code for type errors", uploadImage: "Upload an image others can use", remoteRun: "Run a command on another computer",
    remoteRunOn: (host: string) => `Run a command on another computer (${host})`, stopProgram: "Stop a running program",
    aFile: "a file", internetScript: "Run a script from the internet",
  },
  {
    theFile: (name) => `file ${name}`, theFolder: (path) => `folder ${path}`, files: "file", countFiles: (n) => `${fmtInt(n)} file`,
    filesOrFolders: "file atau folder", countFilesOrFolders: (n) => `${fmtInt(n)} file atau folder`,
    everythingComputer: "semua yang ada di komputer ini", homeFolder: "seluruh folder home", everythingHere: "semua isi folder saat ini",
    readFiles: "Baca file", readSecret: (what) => `Baca ${what}, yang mungkin berisi rahasia`, read: (what) => `Baca ${what}`,
    del: (what) => `Hapus ${what}`,
    sharedRepo: "repositori bersama", sharedRepoNamed: (remote) => `repositori bersama (${remote})`,
    delRefs: (place) => `Hapus branch atau tag di ${place}`, replaceHistory: (place) => `Ganti riwayat di ${place}`,
    sendCommits: (place) => `Kirim commit ke ${place}`, sendCommitsTags: (place) => `Kirim commit dan tag ke ${place}`,
    lookHistory: "Lihat riwayat atau perubahan proyek", markForCommit: "Tandai perubahan untuk commit berikutnya", changeLastCommit: "Ubah commit terakhir",
    saveCommit: "Simpan perubahan sebagai commit", fetch: "Ambil commit terbaru, tanpa mengubah file", pull: "Masukkan commit terbaru ke folder ini",
    clone: "Download salinan sebuah repositori", merge: "Gabungkan branch lain ke branch ini", startBranch: (b) => `Mulai branch ${b}`, switchBranch: (b) => `Beralih ke branch ${b}`,
    throwAway: "Buang perubahan yang belum di-commit", unmark: "Batalkan tanda perubahan untuk commit berikutnya", resetHard: "Kembali ke keadaan tersimpan dan buang perubahan setelahnya",
    cleanAll: "Hapus semua file yang tidak dikenal git", stash: "Sisihkan perubahan yang belum di-commit", stashLook: "Lihat perubahan yang disisihkan", stashDrop: "Hapus perubahan yang disisihkan", stashPop: "Kembalikan perubahan yang disisihkan",
    delTag: "Hapus sebuah tag", markVersion: (b) => `Tandai versi ini sebagai ${b}`, delBranch: (b) => `Hapus branch ${b}`, delBranches: "Hapus beberapa branch", makeBranch: (b) => `Buat branch ${b}`,
    lookGithub: "Lihat proyek di GitHub", draftRelease: "Buat draf rilis di GitHub", publishRelease: "Terbitkan rilis", delRelease: "Hapus rilis di GitHub",
    delRepo: "Hapus seluruh repositori di GitHub", openPr: "Buka PR di GitHub", mergePr: "Gabungkan PR di GitHub", closeRequest: "Tutup permintaan di GitHub",
    writeGithub: "Tulis di GitHub, terlihat oleh orang lain", startJob: "Mulai job di GitHub",
    projectScript: "skrip proyek", theScript: "skrip", makeTask: "tugas make proyek",
    runNamed: (kind, name) => `Jalankan ${kind} ${name}`, run: (kind) => `Jalankan ${kind}`,
    publishPackage: "Terbitkan paket untuk semua orang", runTests: "Jalankan test proyek", wholeComputer: " untuk seluruh komputer",
    installProject: (place) => `Pasang paket proyek${place}`,
    installOne: (name, place) => `Pasang paket ${name}${place}`, installMany: (n, place) => `Pasang ${fmtInt(n)} paket${place}`,
    removeOne: (name, place) => `Hapus paket ${name}${place}`, removeMany: (n, place) => `Hapus ${fmtInt(n)} paket${place}`,
    pageHere: "halaman di komputer ini", askDelete: (place) => `Minta ${place} menghapus sesuatu`, sendData: (place) => `Kirim data ke ${place}`,
    download: (place) => `Download file dari ${place}`, getPage: (place) => `Ambil halaman dari ${place}`,
    searchSecret: "Cari di file yang mungkin berisi rahasia", write: (what) => `Tulis ${what}`, lookFolder: "Lihat isi sebuah folder", lookComputer: "Lihat keadaan komputer ini",
    searchFiles: "Cari di file", delFound: "Hapus semua file yang ditemukan", removeEmpty: "Hapus folder kosong", toTrash: "Pindahkan file ke tempat sampah",
    makeFolder: (name) => `Buat folder ${name}`, makeFolders: "Buat beberapa folder", make: (what) => `Buat ${what}`,
    copySecret: "Salin file yang mungkin berisi rahasia", copy: "Salin file", move: "Pindahkan atau ganti nama file", chmod: "Ubah siapa yang boleh memakai file", edit: (what) => `Edit ${what}`,
    typeCheck: "Periksa kesalahan tipe di kode", uploadImage: "Upload image yang bisa dipakai orang lain", remoteRun: "Jalankan perintah di komputer lain",
    remoteRunOn: (host) => `Jalankan perintah di komputer lain (${host})`, stopProgram: "Hentikan program yang sedang berjalan",
    aFile: "sebuah file", internetScript: "Jalankan skrip dari internet",
  },
);

/** A sentence, or a part of one, in whichever language's words it is given. */
export type Phrase = (t: ReturnType<typeof SAY>) => string;

export const sayIn = (p: Phrase, lang: Lang): string => p(SAY(lang));
const act = (say: Phrase, verb: Verb,rank: number, final = false): Act => ({ say: sayIn(say, "en"), id: sayIn(say, "id"), verb, rank, final });
const look = (say: Phrase): Act => act(say, VERB.allow,5);

/** Scripts named like this do more than build or test. */
const FINAL_NAME = /deploy|release|publish|push|delete|destroy|drop|wipe|clean|purge|reset|prod|migrat|send/i;
/** Files whose content is a secret as a rule. */
const SECRET_NAME = /(^|\/)(\.env(\.[\w-]+)?|\.netrc|\.npmrc|\.pgpass|id_[a-z0-9]+|credentials[\w.-]*|secrets?[\w.-]*|[\w.-]+\.(pem|key|p12|pfx))$|(^|\/)\.(ssh|aws|gnupg)(\/|$)/i;
const SAFE_NAME = /^[\p{L}\p{N} ._@+-]{1,60}$/u;
const HOST = /^[a-z0-9][a-z0-9.-]{0,80}$/i;
const PACKAGE = /^@?[a-z0-9][\w.-]*(\/[\w.-]+)?(@[\w.^~-]+)?$/i;

const texts = (ws: readonly Word[]) => ws.map((w) => w.text);
const flagsOf = (ws: readonly Word[]) => texts(ws).filter((t) => t.startsWith("-") && t !== "-");
const argsOf = (ws: readonly Word[]) => ws.filter((w) => !w.text.startsWith("-") || w.text === "-");
/** Every flag is known; "-rf" counts as "-r" and "-f". */
const only = (flags: readonly string[], known: RegExp) => flags.every((f) => (/^-[A-Za-z]{2,}$/.test(f) ? [...f.slice(1)].every((c) => known.test(`-${c}`)) : known.test(f)));
const has = (flags: readonly string[], letter: string, long?: string) => flags.some((f) => (/^-[A-Za-z]+$/.test(f) ? f.includes(letter, 1) : !!long && f.startsWith(long)));

/** The last part of a path, when it can be read as one plain name; else null (a variable, a pattern, "..", odd letters). */
export function nameOf(w: Word): string | null {
  if (w.dynamic || w.glob || w.text.split("/").includes("..")) return null;
  const last = w.text.replace(/\/+$/, "").split("/").at(-1) ?? "";
  return SAFE_NAME.test(last) && last !== "." && last !== "~" ? last : null;
}
/** "the file a.ts", "3 files", or "files" when they cannot be named or counted. */
export function filesWords(ws: readonly Word[]): Phrase {
  if (ws.length === 1) { const n = nameOf(ws[0]!); return (t) => (n ? t.theFile(n) : t.files); }
  const counted = ws.length && ws.every((w) => !w.dynamic && !w.glob);
  return (t) => (counted ? t.countFiles(ws.length) : t.files);
}
export const isSecretPath = (path: string): boolean => SECRET_NAME.test(path);

export function writeFiles(ws: readonly Word[]): Act {
  const what = filesWords(ws);
  return act((t) => t.write(what(t)), VERB.write,32);
}
export const internetScript = (): Act => act((t) => t.internetScript, VERB.run,84, true);

function readFiles(ws: readonly Word[]): Act {
  if (ws.length === 0) return look((t) => t.readFiles);
  const what = filesWords(ws);
  if (ws.some((w) => isSecretPath(w.text))) return act((t) => t.readSecret(what(t)), VERB.read, 45);
  return look((t) => t.read(what(t)));
}

/** Deleting for good (`rm`). Places that hold more than their name says are named in full. */
function removes(ws: readonly Word[], moved: Around["moved"]): Act {
  const targets = argsOf(ws);
  const gone = (what: Phrase) => act((t) => t.del(what(t)), VERB.delete,80, true);
  if (targets.length !== 1) {
    const counted = targets.length && targets.every((w) => !w.dynamic && !w.glob);
    return gone((t) => (counted ? t.countFilesOrFolders(targets.length) : t.filesOrFolders));
  }
  const [t] = targets as [Word];
  const path = t.text.replace(/(.)\/+$/, "$1");
  if (path === "/" || path === "/*") return gone((s) => s.everythingComputer);
  if (/^(~|\$HOME|\$\{HOME\}|\/Users\/[^/]+|\/home\/[^/]+)(\/\*)?$/.test(path)) return gone((s) => s.homeFolder);
  if (/^(\.|\.\/\*|\*|\$PWD|\$\{PWD\})$/.test(path)) return gone((s) => (moved ? s.filesOrFolders : s.everythingHere));
  const name = moved === "far" && !path.startsWith("/") ? null : nameOf(t); // "usr" after "cd /" is not a folder of the project
  if (!name) return gone((s) => s.filesOrFolders);
  if (/^\/[^/]+$/.test(path)) return gone((s) => s.theFolder(path)); // "/etc": the short name would hide where it is
  if (has(flagsOf(ws), "r", "--recursive") || has(flagsOf(ws), "R")) return gone((s) => (/.\.[A-Za-z0-9]+$/.test(name) ? name : s.theFolder(name)));
  return gone((s) => s.theFile(name));
}

const PUSH_FLAGS = /^(-[uqvfnd]|--(set-upstream|quiet|verbose|progress|porcelain|atomic|all|tags|follow-tags|no-verify|force|force-with-lease(=.*)?|force-if-includes|delete|mirror|prune))$/;
function push(ws: readonly Word[], near: Around): Said {
  const flags = flagsOf(ws);
  const args = argsOf(ws);
  if (ws.some((w) => w.dynamic || w.glob) || !only(flags, PUSH_FLAGS) || has(flags, "n", "--dry-run")) return null;
  const [remote, ...refs] = texts(args);
  const place: Phrase = (t) => (near.github || /github\.com[:/]/.test(remote ?? "") ? "GitHub" : remote && SAFE_NAME.test(remote) ? t.sharedRepoNamed(remote) : t.sharedRepo);
  if (flags.some((f) => /^--(delete|mirror|prune)$/.test(f)) || has(flags, "d") || refs.some((r) => r.startsWith(":"))) return act((t) => t.delRefs(place(t)), VERB.delete,86, true);
  if (has(flags, "f", "--force") || refs.some((r) => r.startsWith("+"))) return act((t) => t.replaceHistory(place(t)), VERB.replace,88, true);
  const tags = flags.some((f) => /tags$/.test(f));
  return act((t) => (tags ? t.sendCommitsTags(place(t)) : t.sendCommits(place(t))), VERB.send,70, true);
}

const GIT_LOOK = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-remote", "blame", "describe", "shortlog", "reflog", "merge-base", "cat-file", "rev-list"]);
function git(ws: readonly Word[], near: Around): Said {
  let rest = [...ws];
  while (rest[0]?.text === "-C") rest = rest.slice(2);
  const [sub, ...args] = rest;
  if (!sub || sub.dynamic || sub.text.startsWith("-")) return null;
  const flags = flagsOf(args);
  const names = argsOf(args);
  const first = names[0];
  const branch = first ? nameOf(first) : null;
  if (GIT_LOOK.has(sub.text)) return sub.text === "reflog" && names.length ? null : flags.some((f) => /^--(output|ext-diff|textconv|upload-pack|exec)/.test(f)) || args.some((w) => w.dynamic) ? null : look((t) => t.lookHistory);
  switch (sub.text) {
    case "push": return push(args, near);
    case "add": return act((t) => t.markForCommit, VERB.allow,15);
    case "commit": return args.some((w) => w.text === "--amend") ? act((t) => t.changeLastCommit, VERB.commit,28) : act((t) => t.saveCommit, VERB.commit,25);
    case "fetch": return args.some((w) => w.dynamic) || !only(flags, /^(-[apqtv]|--(all|prune|tags|quiet|verbose))$/) ? null : act((t) => t.fetch, VERB.allow,10);
    case "pull": return args.some((w) => w.dynamic) || !only(flags, /^(-[qvr]|--(rebase|ff-only|no-rebase|quiet|verbose|ff|no-ff))$/) ? null : act((t) => t.pull, VERB.allow,26);
    case "clone": return args.some((w) => w.dynamic) || !only(flags, /^(-[q]|--(depth(=\d+)?|quiet|single-branch))$/) ? null : act((t) => t.clone, VERB.download,20);
    case "merge": return flags.length || names.length !== 1 ? null : act((t) => t.merge, VERB.merge,27);
    case "switch": return names.length === 1 && branch && only(flags, /^(-c|--create)$/) ? act((t) => (flags.length ? t.startBranch(branch) : t.switchBranch(branch)), VERB.switch,20) : null;
    case "checkout":
      if (names.length === 1 && branch && flags.length === 1 && flags[0] === "-b") return act((t) => t.startBranch(branch), VERB.switch,20);
      return args.some((w) => w.text === "--") || first?.text === "." ? act((t) => t.throwAway, VERB.throwAway,78, true) : null;
    case "restore": return flags.length === 1 && flags[0] === "--staged" ? act((t) => t.unmark, VERB.allow,15) : flags.length ? null : act((t) => t.throwAway, VERB.throwAway,78, true);
    case "reset": return flags.includes("--hard") ? act((t) => t.resetHard, VERB.throwAway,79, true) : null;
    case "clean": return has(flags, "n", "--dry-run") || !has(flags, "f", "--force") ? null : act((t) => t.cleanAll, VERB.delete,81, true);
    case "stash":
      if (!first || first.text === "push") return act((t) => t.stash, VERB.allow,24);
      return first.text === "list" || first.text === "show" ? look((t) => t.stashLook) : first.text === "drop" || first.text === "clear" ? act((t) => t.stashDrop, VERB.delete,77, true) : first.text === "pop" || first.text === "apply" ? act((t) => t.stashPop, VERB.allow,24) : null;
    case "tag":
      if (has(flags, "d", "--delete")) return act((t) => t.delTag, VERB.delete,60, true);
      return !names.length && only(flags, /^(-l|--list)$/) ? look((t) => t.lookHistory) : branch && only(flags, /^(-[am]|--(annotate|message))$/) ? act((t) => t.markVersion(branch), VERB.allow,28) : null;
    case "branch":
      if (has(flags, "D") || has(flags, "d", "--delete")) return act((t) => (branch && names.length === 1 ? t.delBranch(branch) : t.delBranches), VERB.delete,60, true);
      return !names.length && only(flags, /^(-[avr]|--(all|list|show-current|remotes))$/) ? look((t) => t.lookHistory) : names.length === 1 && branch && !flags.length ? act((t) => t.makeBranch(branch), VERB.allow,15) : null;
    default: return null;
  }
}

function gh(ws: readonly Word[]): Said {
  const [a, b] = texts(argsOf(ws));
  const flags = flagsOf(ws);
  const what = `${a ?? ""} ${b ?? ""}`;
  if (/^(pr|issue|run|release|repo|workflow) (view|list|status|checks|diff|watch)$/.test(what)) return look((t) => t.lookGithub);
  switch (what) {
    case "release create": return flags.some((f) => /^(-d|--draft)(=|$)/.test(f)) ? act((t) => t.draftRelease, VERB.allow,50) : act((t) => t.publishRelease, VERB.publish,90, true);
    case "release delete": return act((t) => t.delRelease, VERB.delete,87, true);
    case "repo delete": return act((t) => t.delRepo, VERB.delete,95, true);
    case "pr create": return act((t) => t.openPr, VERB.open,55);
    case "pr merge": return act((t) => t.mergePr, VERB.merge,85, true);
    case "pr close": case "issue close": return act((t) => t.closeRequest, VERB.close,50);
    case "pr comment": case "issue comment": case "issue create": return act((t) => t.writeGithub, VERB.send,65, true);
    case "workflow run": return act((t) => t.startJob, VERB.start,75, true);
    default: return null;
  }
}

/** A project's own script by name; what it does is up to the project. */
const script = (name: string | null, kind: Phrase = (t) => t.projectScript): Act =>
  act((t) => (name ? t.runNamed(kind(t), name) : t.run(kind(t))), VERB.run,name && !FINAL_NAME.test(name) ? 40 : 60, !name || FINAL_NAME.test(name));

/** Flags that change neither what is installed nor from where. */
const INSTALL_FLAGS = /^(-[DdEgfqyU]|--(save|save-dev|dev|save-exact|exact|global|force|quiet|silent|yes|upgrade|user|cask|frozen-lockfile|legacy-peer-deps|ignore-scripts|no-save|no-audit|no-fund))$/;
const SCRIPT_FILE =/\.(m?[jt]sx?|cjs|py|sh|bash|zsh|rb|php|pl)$/;
function packages(tool: string, ws: readonly Word[]): Said {
  const [sub, ...args] = ws;
  if (!sub || sub.dynamic) return null;
  const flags = flagsOf(args);
  const names = argsOf(args);
  if (flags.some((f) => /^--dry-run/.test(f))) return null;
  switch (sub.text) {
    case "publish": return act((t) => t.publishPackage, VERB.publish,92, true);
    case "test": case "t": return args.some((w) => w.dynamic) ? null : act((t) => t.runTests, VERB.run,30);
    case "run": case "run-script": return names[0] && SCRIPT_FILE.test(names[0].text) ? file(names[0]) : names[0] ? script(nameOf(names[0])) : null;
    case "install": case "i": case "ci": case "add": case "remove": case "uninstall": case "rm": {
      if (args.some((w) => w.dynamic) || !only(flags, INSTALL_FLAGS) || !names.every((w) => PACKAGE.test(w.text))) return null;
      const away = /^(remove|uninstall|rm)$/.test(sub.text);
      const place: Phrase = (t) => (has(flags, "g", "--global") ? t.wholeComputer : "");
      if (!names.length) return away ? null : act((t) => t.installProject(place(t)), VERB.install,35);
      const what: Phrase = (t) => (names.length === 1 ? (away ? t.removeOne : t.installOne)(names[0]!.text, place(t)) : (away ? t.removeMany : t.installMany)(names.length, place(t)));
      return act(what, away ? VERB.remove : VERB.install, 36);
    }
    default: return tool === "bun" && SCRIPT_FILE.test(sub.text) ? file(sub) : null;
  }
}
/** A script file, by name. */
const file = (w: Word): Act => script(nameOf(w), (t) => t.theScript);

const READ_FLAGS = /^(-[sSfLIivk4]|--(silent|show-error|fail|location|head|include|verbose|compressed|insecure))$/;
/** `curl`: only its common forms, each flag known. */
function curl(ws: readonly Word[]): Said {
  let sends = false, deletes = false, saves = false, url: string | null = null;
  for (let i = 0; i < ws.length; i++) {
    const t = ws[i]!.text;
    if (/^(-X|--request)$/.test(t)) {
      const method = (ws[++i]?.text ?? "").toUpperCase();
      if (method === "DELETE") deletes = true;
      else if (method !== "GET" && method !== "HEAD") sends = true;
    } else if (/^(-d|-F|-T|--data|--data-raw|--data-binary|--data-urlencode|--json|--form|--upload-file)$/.test(t)) { sends = true; i++; }
    else if (/^(-H|--header|-A|--user-agent|-m|--max-time|-w|--write-out|--connect-timeout|--retry)$/.test(t)) i++;
    else if (/^(-o|--output)$/.test(t)) saves = ws[++i]?.text !== "/dev/null" || saves;
    else if (/^(-O|--remote-name)$/.test(t)) saves = true;
    else if (t.startsWith("-")) { if (!only([t], READ_FLAGS)) return null; }
    else if (url !== null) return null;
    else url = t;
  }
  const host = /^(?:https?:\/\/)?([^/:?#@]+)(?::\d+)?(?:[/?#]|$)/i.exec(url ?? "")?.[1];
  if (!host || !HOST.test(host)) return null;
  const here = /^(localhost|127\.0\.0\.1)$/.test(host);
  const place: Phrase = (t) => (here ? t.pageHere : host);
  if (deletes) return act((t) => t.askDelete(place(t)), VERB.delete,82, true);
  if (sends) return act((t) => t.sendData(place(t)), VERB.send,68, !here);
  return saves ? act((t) => t.download(place(t)), VERB.download,22) : look((t) => t.getPage(place(t)));
}

/** Tools that only read what they are given. */
const SHOW = new Set(["cat", "head", "tail", "less", "wc", "nl", "file", "stat", "md5", "shasum"]);
const FILTER = new Set([...SHOW, "grep", "egrep", "fgrep", "cut", "tr", "jq", "uniq", "column", "rev", "cat"]);
const SYSTEM = new Set(["ps", "df", "du", "uname", "whoami", "uptime", "id", "which", "lsof"]);
const FOLDER_LOOK = new Set(["ls", "pwd", "basename", "dirname", "realpath"]);
const SILENT = new Set(["cd", "echo", "printf", "true", "false", ":", "sleep", "test", "[", "wait", "set"]);

/** What `name args` does, or null. `args` may hold variables: each rule decides whether they matter. */
export function commandWords(name: string, args: readonly Word[], near: Around): Said {
  const flags = flagsOf(args);
  const names = argsOf(args);
  if (SILENT.has(name)) return "silent";
  if (/^([ef]?grep|rg)$/.test(name) && names.some((w) => isSecretPath(w.text))) return act((t) => t.searchSecret, VERB.read, 45);
  if (near.piped && FILTER.has(name) && !(name === "uniq" && names.length > 1)) return "silent";
  if (near.piped && name === "sort" && !has(flags, "o", "--output")) return "silent";
  if (near.piped && name === "tee") return names.length ? writeFiles(names) : "silent";
  if (SHOW.has(name)) return name === "tail" || name === "head" ? readFiles(names.filter((w) => !/^\d+$/.test(w.text))) : readFiles(names);
  if (FOLDER_LOOK.has(name)) return look((t) => t.lookFolder);
  if (SYSTEM.has(name)) return look((t) => t.lookComputer);
  switch (name) {
    case "grep": case "rg": return args.some((w) => w.dynamic) || flags.some((f) => /^--pre/.test(f)) ? null : look((t) => t.searchFiles);
    case "find":
      if (args.some((w) => w.dynamic) || flags.some((f) => /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(f))) return null;
      return flags.includes("-delete") ? act((t) => t.delFound, VERB.delete,81, true) : look((t) => t.searchFiles);
    case "git": return git(args, near);
    case "gh": return gh(args);
    case "rm": return names.length ? removes(args, near.moved) : null;
    case "rmdir": return act((t) => t.removeEmpty, VERB.remove,20);
    case "trash": return names.length ? act((t) => t.toTrash, VERB.move,30) : null;
    case "xargs": return names[0]?.text === "rm" ? act((t) => t.delFound, VERB.delete,81, true) : null;
    case "mkdir": { const one = names.length === 1 ? nameOf(names[0]!) : null; return act((t) => (one ? t.makeFolder(one) : t.makeFolders), VERB.allow,12); }
    case "touch": { const what = filesWords(names); return act((t) => t.make(what(t)), VERB.allow,12); }
    case "cp": return names.length < 2 ? null : names.some((w) => isSecretPath(w.text)) ? act((t) => t.copySecret, VERB.copy,45) : act((t) => t.copy, VERB.copy,30);
    case "mv": return names.length < 2 ? null : names.at(-1)!.text.includes(".Trash") ? act((t) => t.toTrash, VERB.move,30) : act((t) => t.move, VERB.move,33);
    case "chmod": case "chown": return act((t) => t.chmod, VERB.change,38);
    case "sed": { // only `sed -i 's/a/b/' files`: other sed scripts can write files or run commands
      const [rule, ...files] = names.filter((w) => w.text !== "");
      const what = filesWords(files);
      return flags.length === 1 && flags[0] === "-i" && rule && !rule.dynamic && /^s([/|#,])(?:(?!\1).)*\1(?:(?!\1).)*\1[gI\d]*$/.test(rule.text) && files.length ? act((t) => t.edit(what(t)), VERB.edit,34) : null;
    }
    case "tsc": return flags.includes("--noEmit") ? look((t) => t.typeCheck) : null;
    case "npm": case "pnpm": case "yarn": case "bun": return packages(name, args);
    case "npx": case "bunx": return args[0]?.text === "tsc" ? commandWords("tsc", args.slice(1), near) : null;
    case "pip": case "pip3": case "brew": return args[0]?.text === "install" ? packages("pip", args) : null;
    case "node": case "python": case "python3": case "ruby": return args[0] && SCRIPT_FILE.test(args[0].text) ? file(args[0]) : null;
    case "make": {
      if (args.some((w) => w.dynamic || w.text.startsWith("-")) || args.length > 1) return null;
      return script(args[0] ? nameOf(args[0]) : "make", (t) => t.makeTask);
    }
    case "docker": return args[0]?.text === "push" ? act((t) => t.uploadImage, VERB.publish,89, true) : null;
    case "curl": return curl(args);
    case "ssh": { // with options the first plain word may be an option's value, so no computer is named
      const host = !flags.length && names[0] && !names[0].dynamic ? names[0].text.split("@").at(-1)! : "";
      return act((t) => (HOST.test(host) ? t.remoteRunOn(host) : t.remoteRun), VERB.run,66, true);
    }
    case "kill": case "pkill": case "killall": return act((t) => t.stopProgram, VERB.stop,42);
    default: return null;
  }
}
export { SCRIPT_FILE, file as scriptFile };
