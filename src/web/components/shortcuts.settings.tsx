import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { isMac } from "@/components/command.palette.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ON_COMPUTER, OnComputerNote, readOnlyNote, SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { LineMark } from "@/components/settings.mark.tsx";
import { KeyCaps } from "@/components/shortcuts.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { touchScreen } from "@/lib/first.field.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { shortcutSpot } from "@/lib/palette.shortcuts.ts";
import { CONFIG_PATH, putSetting, type ConfigView } from "@/lib/settings.client.ts";
import { sectionOf, type SettingEntry } from "@/lib/settings.registry.ts";
import { DEFAULTS, isChanged, pressFor, pressOf, problemOf, setOverrides, setRecording, type ActionId } from "@/lib/shortcuts.keys.ts";
import { ACTION_IDS, keysOf, MORE_SHORTCUTS, nameOfAction, topShortcuts, useAllKeys, type Shortcut } from "@/lib/shortcuts.list.ts";
import { onOwnComputer, ownComputerAnswer, sameComputer } from "@/lib/sound.ring.ts";
import type { OutsideKeysState } from "../../server/keys.child.ts";
import { words } from "../../lang/lang.ts";
import { formatChord, parseChord, signOf, type Chord } from "../../shortcuts/shortcuts.chord.ts";
import { outsideKey } from "../../shortcuts/shortcuts.defaults.ts";
import { DASHBOARD_PORT } from "../../sounds/sounds.ring.ts";

const SAY = words(
  {
    voice: "Voice", everywhere: "Everywhere", workspace: "Workspace", fixed: "Fixed keys",
    change: "Change", changeOf: (what: string) => `Change the shortcut for ${what}`, press: "Press the new keys", reset: "Reset", back: (key: string) => `Back to ${key}`,
    resetAll: "Reset all", allBack: "Every shortcut is back to its default.", swap: "Swap", none: "None",
    used: (what: string) => `This is the key for ${what}.`, bare: "Add Alt, Cmd or Ctrl.", browser: "The browser keeps this key.", cannot: "Use a letter, a digit or a sign.",
    failed: "Not saved. Try again.", unread: "Your own shortcuts couldn't be read.", retry: "Retry",
    outside: "Also in other apps",
    outsideHelp: (key: string) => `Hold Control as well${key ? `, such as ${key} to dictate` : ""}. Pausing a reply works only on this page.`,
    elsewhere: "This switch is for the Mac this dashboard runs on; another Mac uses its own.", deaf: "The keys can't be heard right now. Trying again by itself.",
    takenApp: (key: string) => `${key} is used by another app. Choose another key.`, takenSystem: (key: string) => `macOS uses ${key}. Choose another key.`,
  },
  {
    voice: "Suara", everywhere: "Di semua halaman", workspace: "Workspace", fixed: "Tombol tetap",
    change: "Ganti", changeOf: (what) => `Ganti shortcut untuk ${what}`, press: "Tekan tombol baru", reset: "Kembalikan ke bawaan", back: (key) => `Kembali ke ${key}`,
    resetAll: "Kembalikan semua ke bawaan", allBack: "Semua shortcut kembali ke bawaan.", swap: "Tukar", none: "Tidak ada",
    used: (what) => `Ini tombol untuk ${what}.`, bare: "Tambahkan Alt, Cmd, atau Ctrl.", browser: "Tombol ini dipakai browser.", cannot: "Pakai huruf, angka, atau tanda baca.",
    failed: "Belum tersimpan. Coba lagi.", unread: "Shortcut pilihan Anda gagal dibaca.", retry: "Coba lagi",
    outside: "Juga di aplikasi lain",
    outsideHelp: (key) => `Tekan juga Control${key ? `, misalnya ${key} untuk dikte` : ""}. Jeda balasan hanya bisa di halaman ini.`,
    elsewhere: "Saklar ini untuk Mac tempat dashboard ini berjalan; Mac lain memakai saklarnya sendiri.", deaf: "Tombolnya belum bisa didengar. Dicoba lagi otomatis.",
    takenApp: (key) => `${key} dipakai aplikasi lain. Pilih tombol lain.`, takenSystem: (key) => `${key} dipakai macOS. Pilih tombol lain.`,
  },
);

/** The rows by group, in page order; the ones without an id stand under Fixed keys. */
export const SHORTCUT_GROUPS = {
  voice: ["dictate", "conversation", "endConversation", "replies", "wake", "speech"],
  everywhere: ["search", "notes", "reminders", "jobs", "messages", "working", "screenshot", "approval", "settings", "menu"],
  workspace: ["newChat", "findProject", "nextNeeds", "files", "openFolder", "chats", "rail", "collapse", "minimize", "box", "question", "attach"],
} as const satisfies Record<string, readonly ActionId[]>;

const SETTING = "shortcuts";
const HTTP_STALE = 412;

/** The key of every action: the default, or the user's own. */
type Keys = Readonly<Record<ActionId, Chord>>;
/** A change on top of the keys as they are; or the action that has the wanted key. */
type Edit = (now: Keys) => { keys: Keys } | { usedBy: ActionId };

const same = (a: Chord, b: Chord): boolean => formatChord(a) === formatChord(b);
const entriesOf = (view: ConfigView): string[] => {
  const value = view.settings.find((s) => s.key === SETTING)?.value;
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
};
/** The same reading as the page's own table (`setOverrides`): what cannot be a key is skipped, the last one for an action wins. */
function keysFrom(entries: readonly string[]): Keys {
  const keys: Record<ActionId, Chord> = { ...DEFAULTS };
  for (const entry of entries) {
    const [id, chord] = [entry.slice(0, entry.indexOf("=")).trim(), parseChord(entry.slice(entry.indexOf("=") + 1))];
    if (!Object.hasOwn(DEFAULTS, id) || !chord) continue;
    const why = problemOf(id as ActionId, chord)?.why;
    if (why !== "bare" && why !== "browser") keys[id as ActionId] = chord;
  }
  return keys;
}
/** What is stored: only the keys that are not the default. */
const entriesFrom = (keys: Keys): string[] => ACTION_IDS.filter((id) => !same(keys[id], DEFAULTS[id])).map((id) => `${id}=${formatChord(keys[id])}`);

/** `chord` for `id`; an action that has it already gives it up only when it is `swap`, and gets the old key of `id`. */
const giveKey = (id: ActionId, chord: Chord, swap?: ActionId): Edit => (now) => {
  const by = ACTION_IDS.find((x) => x !== id && same(now[x], chord));
  if (by && by !== swap) return { usedBy: by };
  return { keys: { ...now, [id]: chord, ...(by ? { [by]: now[id] } : {}) } };
};

/**
 * Saves one change in one request. What the page loaded may be old (another window, the CLI): then the settings are read again, the change is
 * put on top of them and sent once more. The page's keys follow the answer of the server, never the wish; it throws when nothing was saved.
 */
export async function saveKeys(edit: Edit, view: ConfigView): Promise<{ view: ConfigView; usedBy?: ActionId }> {
  const put = async (on: ConfigView) => {
    const next = edit(keysFrom(entriesOf(on)));
    if ("usedBy" in next) return { view: on, usedBy: next.usedBy };
    const entries = entriesFrom(next.keys);
    const saved = await putSetting(SETTING, entries.length ? { value: entries } : { reset: true }, on.etag);
    setOverrides(entriesOf(saved));
    return { view: saved };
  };
  try {
    const first = await put(view);
    if (!first.usedBy) return first;
  } catch (err) {
    if (!(err instanceof ApiWriteError) || err.status !== HTTP_STALE) throw err;
  }
  const fresh = await getJson<ConfigView>(CONFIG_PATH);
  setOverrides(entriesOf(fresh));
  return put(fresh);
}

const OUTSIDE_SETTING = "shortcutsOutside";
/** Saves the switch; like `saveKeys`, a page that is stale reads the settings again and sends once more. */
async function saveOutside(on: boolean, view: ConfigView): Promise<ConfigView> {
  const put = (etag: string) => putSetting(OUTSIDE_SETTING, on ? { reset: true } : { value: false }, etag);
  try {
    return await put(view.etag);
  } catch (err) {
    if (!(err instanceof ApiWriteError) || err.status !== HTTP_STALE) throw err;
  }
  const fresh = await getJson<ConfigView>(CONFIG_PATH);
  setOverrides(entriesOf(fresh));
  return put(fresh.etag);
}

const OUTSIDE_PATH = "/api/shortcuts/outside";
const OUTSIDE_EVERY_MS = 10_000;
/** The listener reads the settings every 2 s. */
const OUTSIDE_AFTER_SAVE_MS = 3_000;

/** What the server says about the keys in other apps: read on opening, after each of `saves`, and every 10 s, only while the page is visible. */
function useOutside(saves: number): OutsideKeysState | null {
  const [state, setState] = useState<OutsideKeysState | null>(null);
  const turn = useRef(0);
  const warned = useRef(false);
  const read = useRef(async () => {
    if (document.visibilityState !== "visible") return;
    const mine = ++turn.current;
    try {
      const next = await getJson<OutsideKeysState>(OUTSIDE_PATH);
      warned.current = false;
      if (mine === turn.current) setState(next);
    } catch (err) {
      if (!warned.current) console.warn("shortcuts: the state of the keys in other apps was not read", err);
      warned.current = true;
    }
  }).current;
  useEffect(() => {
    void read();
    const every = setInterval(() => void read(), OUTSIDE_EVERY_MS);
    return () => { turn.current++; clearInterval(every); };
  }, []);
  useEffect(() => {
    if (!saves) return;
    const later = setTimeout(() => void read(), OUTSIDE_AFTER_SAVE_MS);
    return () => clearTimeout(later);
  }, [saves]);
  return state?.works ? state : null;
}

/** The key heard in other apps for `id`; null when the action has no key. */
function outsideOf(id: ActionId): ReturnType<typeof outsideKey> | null {
  const press = pressOf(id, true);
  return press.key ? outsideKey({ code: press.code, alt: press.altKey, shift: press.shiftKey, mod: press.metaKey }) : null;
}
/** That key as written on a Mac (that is where it is heard); "" when the action has none. */
function outsideText(id: ActionId): string {
  const press = pressOf(id, true), mods = outsideOf(id)?.mods;
  if (!mods) return "";
  return keysOf({ press: () => ({ ...press, ctrlKey: mods.includes("ctrl") }) }, true).map((k) => (k === "Ctrl" ? "⌃" : k)).join("");
}

type Held = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;
const MODIFIERS = ["Shift", "Alt", "AltGraph", "Control", "Meta", "CapsLock", "Fn"];
const SIGN_CODES = ["Backslash", "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight", "Minus", "Equal", "Backquote"];

/** The key that was pressed, as the table hears it: the typed letter or sign with Cmd/Ctrl (Dvorak), the place of the key with Alt; null when no action can have it. */
export function chordOfPress(e: Held & Pick<KeyboardEvent, "key" | "code">): Chord | null {
  const mod = e.metaKey || e.ctrlKey;
  let code: string | undefined = e.code;
  if (mod && /^[a-z]$/i.test(e.key)) code = `Key${e.key.toUpperCase()}`;
  else if (mod && !e.shiftKey && !e.code.startsWith("Digit")) code = SIGN_CODES.find((c) => signOf(c) === e.key);
  else if (mod && e.code.startsWith("Key")) code = undefined; // a sign on the place of a letter: the table would wait for the letter
  if (!code || signOf(code) === null) return null;
  return { code, ...(mod ? { mod: true } : {}), ...(e.altKey ? { alt: true } : {}), ...(e.shiftKey ? { shift: true } : {}) };
}

/**
 * Listens for new keys in `row` before anything else on the page: no other listener sees a key meanwhile. Esc, a press or focus outside the
 * row, or another window cancels. `onKeys` answers whether the keys are taken; then it stops. Returns the stop.
 */
export function recordKeys(row: Pick<HTMLElement, "contains">, on: { held: (e: Held) => void; keys: (chord: Chord | null) => boolean; cancel: (byKey: boolean) => void }): () => void {
  const inRow = (e: Event) => row.contains(e.target as Node | null);
  /** The key that ended it is often still down: its repeats must not press the new shortcut (or Esc) on the page. */
  const swallowRepeats = (code: string) => {
    const again = (e: KeyboardEvent) => {
      if (!e.repeat || e.code !== code) { window.removeEventListener("keydown", again, true); return; }
      e.preventDefault(); e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", again, true);
  };
  const down = (e: KeyboardEvent) => {
    e.stopImmediatePropagation();
    const bare = !e.metaKey && !e.ctrlKey && !e.altKey;
    // The keyboard still reaches and presses Swap; leaving the row cancels.
    if (bare && (e.key === "Tab" || ((e.key === "Enter" || e.key === " ") && inRow(e) && (e.target as Element).tagName === "BUTTON"))) return;
    e.preventDefault();
    if (e.repeat) return;
    if (bare && e.key === "Escape") { stop(); swallowRepeats(e.code); on.cancel(true); return; }
    on.held(e);
    if (!MODIFIERS.includes(e.key) && on.keys(chordOfPress(e))) { stop(); swallowRepeats(e.code); }
  };
  const up = (e: KeyboardEvent) => { e.stopImmediatePropagation(); on.held(e); };
  const away = (e: Event) => { if (!inRow(e)) { stop(); on.cancel(false); } };
  const left = () => { stop(); on.cancel(false); };
  const stop = () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("pointerdown", away, true);
    window.removeEventListener("focusin", away, true);
    window.removeEventListener("blur", left);
  };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("pointerdown", away, true);
  window.addEventListener("focusin", away, true);
  window.addEventListener("blur", left);
  return stop;
}

const NOT_HELD: Held = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

/** The box that says "Press the new keys" and shows what is held. */
function Recorder({ row, onKeys, onCancel }: { row: { current: HTMLElement | null }; onKeys: (chord: Chord | null) => boolean; onCancel: (byKey: boolean) => void }) {
  const [held, setHeld] = useState<Held>(NOT_HELD);
  const box = useRef<HTMLSpanElement>(null);
  const on = useRef({ onKeys, onCancel });
  on.current = { onKeys, onCancel };
  useEffect(() => {
    setRecording(true);
    box.current?.focus();
    const stop = recordKeys(row.current!, {
      held: (e) => setHeld({ metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey }),
      keys: (chord) => on.current.onKeys(chord), cancel: (byKey) => on.current.onCancel(byKey),
    });
    return () => { stop(); setRecording(false); };
  }, []);
  const caps = keysOf({ press: () => ({ ...held, key: "…", code: "", isComposing: false }) }, isMac());
  return (
    <span ref={box} tabIndex={-1} className="focus-ring inline-flex min-h-8 items-center gap-1 rounded-md border border-ring px-2 text-xs text-muted-foreground">
      {caps.length > 1 ? <KeyCaps keys={caps} /> : <span role="status">{SAY().press}</span>}
    </span>
  );
}

/** What a row says under its key. */
type Said = { id: ActionId; why: "bare" | "browser" | "cannot" | "failed" } | { id: ActionId; why: "used"; by: ActionId; chord: Chord };
const textOf = (s: Said): string => (s.why === "used" ? SAY().used(nameOfAction(s.by)) : SAY()[s.why]);

const ROW = "flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 transition-colors duration-700 data-[flash]:bg-tone-info-bg";

interface RowProps {
  shortcut: Shortcut & { id: ActionId };
  mac: boolean;
  /** Buttons are drawn: this page may write, and there is a keyboard. */
  edit: boolean;
  busy: boolean;
  listening: boolean;
  said: Said | null;
  /** Why the key is not heard in other apps; an error of the row comes first. */
  taken?: string;
  onListen: () => void;
  onKeys: (chord: Chord | null) => boolean;
  onCancel: () => void;
  onGive: (chord: Chord, swap?: ActionId) => void;
}

/** One action: its name, its key, Change, and Reset once it has another key than the default. */
function Row({ shortcut: s, mac, edit, busy, listening, said, taken, onListen, onKeys, onCancel, onGive }: RowProps) {
  const t = SAY();
  const row = useRef<HTMLDivElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  /** The keys ended it, so the focus goes back to Change; after a click elsewhere it stays where the user put it. */
  const back = useRef(false);
  useEffect(() => { if (!listening && !busy && back.current) { back.current = false; change.current?.focus(); } }, [listening, busy]);
  const keys = keysOf(s, mac);
  const usual = keysOf({ press: (m) => pressFor(DEFAULTS[s.id], m) }, mac).join(mac ? "" : "+");
  return (
    <div ref={row} data-spot={shortcutSpot(s.id)} className={ROW}>
      <span className="min-w-0 flex-1 text-sm font-medium">{s.what}</span>
      <span className="flex flex-none items-center gap-1">
        {listening
          ? <Recorder row={row} onKeys={(chord) => (back.current = onKeys(chord))} onCancel={(byKey) => { back.current = byKey; onCancel(); }} />
          : keys.length ? <KeyCaps keys={keys} /> : <span className="text-xs text-muted-foreground">{t.none}</span>}
      </span>
      {edit && !listening && (
        <span className="flex flex-none items-center gap-1">
          {isChanged(s.id) && (
            <Tooltip content={t.back(usual)}>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onGive(DEFAULTS[s.id])}><RotateCcw aria-hidden />{t.reset}</Button>
            </Tooltip>
          )}
          <Button ref={change} type="button" size="sm" variant="outline" disabled={busy} aria-label={t.changeOf(s.what)} onClick={onListen}>{t.change}</Button>
        </span>
      )}
      {said && (
        <span className="flex basis-full flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          <span role="alert"><LineMark icon={TriangleAlert} small />{textOf(said)}</span>
          {said.why === "used" && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => { back.current = true; onGive(said.chord, said.by); }}>{t.swap}</Button>}
        </span>
      )}
      {!said && taken && <span role="status" className="basis-full text-xs text-tone-warning-fg"><LineMark icon={TriangleAlert} small />{taken}</span>}
    </div>
  );
}

/** Settings › Shortcuts: every key of the page, and the user's own in its place. */
export function ShortcutsSettings({ write, config }: { write: boolean; config: { view: ConfigView | undefined; error: Error | undefined; reload: () => void } }) {
  const t = SAY(), mac = isMac();
  useAllKeys();
  /** The newest settings this page knows: what it loaded, or the answer to its last save. */
  const latest = useRef(config.view);
  /** Where the switch was moved to, until the settings are loaded again. */
  const [wanted, setWanted] = useState<boolean | null>(null);
  useEffect(() => { latest.current = config.view; setWanted(null); }, [config.view]);
  const [saves, setSaves] = useState(0);
  const outside = useOutside(saves);
  useSyncExternalStore(onOwnComputer, ownComputerAnswer, ownComputerAnswer);
  const [listening, setListening] = useState<ActionId | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const setting = config.view?.settings.find((s) => s.key === SETTING);
  const edit = write && !!setting && !setting.lock && !touchScreen();
  const section = sectionOf("shortcuts");

  /** Saves; true when it is saved. `usedBy` hears that the key went to another action meanwhile, `failed` that nothing was saved. */
  const save = async (change: Edit, usedBy: (by: ActionId) => void, failed: () => void): Promise<boolean> => {
    if (!latest.current) return false;
    setBusy(true);
    setSaid(null);
    setNotice(null);
    try {
      const r = await saveKeys(change, latest.current);
      latest.current = r.view;
      config.reload();
      if (r.usedBy) usedBy(r.usedBy);
      else setSaves((n) => n + 1);
      return !r.usedBy;
    } catch (err) {
      console.warn("shortcuts: the change was not saved", err);
      failed();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const give = (id: ActionId, chord: Chord, swap?: ActionId) => {
    setListening(null);
    void save(giveKey(id, chord, swap), (by) => setSaid({ id, why: "used", by, chord }), () => setSaid({ id, why: "failed" }));
  };
  /** The pressed keys: a good one is saved, any other says why and the row goes on listening. */
  const heard = (id: ActionId, chord: Chord | null): boolean => {
    const problem = chord ? problemOf(id, chord) : null;
    if (chord && !problem) { give(id, chord); return true; }
    setSaid(!chord || !problem ? { id, why: "cannot" } : problem.why === "used" ? { id, ...problem, chord } : { id, why: problem.why });
    return false;
  };
  const notSaved = () => setNotice({ tone: "danger", text: t.failed });
  const resetAll = async () => {
    const before = keysFrom(latest.current ? entriesOf(latest.current) : []);
    const undo = () => void save(() => ({ keys: before }), notSaved, notSaved);
    if (await save(() => ({ keys: DEFAULTS }), notSaved, notSaved)) setNotice({ tone: "success", text: t.allBack, undo });
  };

  const outsideRow = config.view?.settings.find((s) => s.key === OUTSIDE_SETTING);
  const on = wanted ?? outsideRow?.value !== false;
  const move = async (to: boolean) => {
    if (!latest.current) return;
    setWanted(to);
    setBusy(true);
    setNotice(null);
    try {
      latest.current = await saveOutside(to, latest.current);
      config.reload();
      setSaves((n) => n + 1);
    } catch (err) {
      console.warn(`shortcuts: ${OUTSIDE_SETTING} was not saved`, err);
      setWanted(null);
      notSaved();
    } finally {
      setBusy(false);
    }
  };
  /** Only for the key the row has now: after a change, the server's answer is about the old one for a while. */
  const takenText = (id: ActionId): string | undefined => {
    const now = on ? outsideOf(id) : null;
    const taken = now && outside?.taken.find((x) => x.id === id && x.code === now.code && String(x.mods) === String(now.mods));
    return taken ? (taken.why === "system" ? t.takenSystem : t.takenApp)(outsideText(id)) : undefined;
  };
  const outsideBlock = () => {
    const at = globalThis.location;
    const help = [t.outsideHelp(outsideText("dictate")), !(at && sameComputer(at, DASHBOARD_PORT)) && t.elsewhere].filter(Boolean).join(" ");
    const entry: SettingEntry = { id: "shortcuts-outside", section: "shortcuts", label: t.outside, help, store: "config", scope: "machine", gate: "local" };
    return (
      <SettingBlock entry={entry} note={outside?.failed && on && <span role="status" className="text-xs text-tone-warning-fg"><LineMark icon={TriangleAlert} small />{t.deaf}</span>}>
        <Switch showState label={t.outside} checked={on} disabled={!write || !outsideRow || !!outsideRow.lock} busy={busy} onCheckedChange={(to) => void move(to)} />
      </SettingBlock>
    );
  };

  const all = [...topShortcuts(isAppWindow()), ...MORE_SHORTCUTS];
  const rowOf = (id: ActionId) => (
    <Row key={id} shortcut={{ ...all.find((s) => s.id === id)!, id }} mac={mac} edit={edit} busy={busy} listening={edit && listening === id} said={said?.id === id ? said : null} taken={takenText(id)}
      onListen={() => { setSaid(null); setListening(id); }} onKeys={(chord) => heard(id, chord)} onCancel={() => { setSaid(null); setListening(null); }} onGive={(chord, swap) => give(id, chord, swap)} />
  );
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={section.label} description={section.description}
        actions={edit && ACTION_IDS.some(isChanged) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void resetAll()}><RotateCcw aria-hidden />{t.resetAll}</Button>} />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {config.error && !config.view && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{t.unread}<Button type="button" size="xs" variant="outline" onClick={config.reload}>{t.retry}</Button></p>
      )}
      {!write ? <p className="px-4 text-xs text-muted-foreground">{readOnlyNote()}</p> : setting?.lock === ON_COMPUTER && <OnComputerNote labels={[]} all />}
      {(["voice", "everywhere", "workspace"] as const).map((g) => <SettingGroup key={g} title={t[g]}>{SHORTCUT_GROUPS[g].map(rowOf)}{g === "voice" && outside && outsideBlock()}</SettingGroup>)}
      <SettingGroup title={t.fixed}>
        {all.filter((s) => !s.id).map((s) => (
          <div key={s.what} className={ROW}>
            <span className="min-w-0 flex-1 text-sm font-medium">{s.what}</span>
            <span className="flex flex-none items-center gap-1"><KeyCaps keys={keysOf(s, mac)} /></span>
          </div>
        ))}
      </SettingGroup>
    </div>
  );
}
