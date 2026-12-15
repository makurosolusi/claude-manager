import type { BrowserKeyCommand } from "../../server/managers.types.ts";
import type { StageInput } from "./browser.view.ts";

// Pure input mapping of the canvas viewer: browser key and pointer events as agent-browser stream input (CDP Input.dispatch* shapes).

/** CDP modifier bits. */
export const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

/** The modifier state of a DOM event as CDP bits. */
export const modifiersOf = (e: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): number =>
  (e.altKey ? MOD.alt : 0) | (e.ctrlKey ? MOD.ctrl : 0) | (e.metaKey ? MOD.meta : 0) | (e.shiftKey ? MOD.shift : 0);

/** True on a Mac client: Meta is the shortcut key there, Ctrl elsewhere. */
export const isMacPlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);

/** The client's platform string; "" where there is no navigator (server render, tests). */
export const clientPlatform = (): string => (typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent || "");

const NAMED_VK: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Pause: 19, CapsLock: 20, Escape: 27, " ": 32,
  PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46,
  Meta: 91, ContextMenu: 93, ";": 186, "=": 187, ",": 188, "-": 189, ".": 190, "/": 191, "`": 192, "[": 219, "\\": 220, "]": 221, "'": 222,
};
const CODE_VK: Record<string, number> = { Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222, Space: 32 };

/** Windows virtual key code of a key: by physical `code` first (layout independent, as Chrome does), then by `key`; 0 when unknown. */
export function virtualKeyCode(key: string, code = ""): number {
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter.charCodeAt(0);
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)?.[1];
  if (digit) return 48 + Number(digit);
  if (CODE_VK[code] !== undefined) return CODE_VK[code]!;
  const f = /^F([0-9]{1,2})$/.exec(key)?.[1];
  if (f && Number(f) >= 1 && Number(f) <= 24) return 111 + Number(f);
  if (NAMED_VK[key] !== undefined) return NAMED_VK[key]!;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  return 0;
}

/** A plain editing command (the server's allowlist also has the `…AndModifySelection` forms of the moves). */
type Command = Exclude<BrowserKeyCommand, `${string}AndModifySelection`>;
const MOVES = new Set<Command>(["moveToBeginningOfLine", "moveToEndOfLine", "moveWordLeft", "moveWordRight", "moveToBeginningOfDocument", "moveToEndOfDocument"]);

/** The command a shortcut runs, following the client's platform conventions; null for a plain key. */
function commandOf(e: KeyLike, mac: boolean): Command | null {
  const primary = mac ? e.metaKey : e.ctrlKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (primary && !e.altKey) {
    if (k === "a") return "selectAll";
    if (k === "c") return "copy";
    if (k === "x") return "cut";
    if (k === "z") return e.shiftKey ? "redo" : "undo";
    if (k === "y" && !mac) return "redo";
  }
  if (mac) {
    if (e.metaKey && k === "ArrowLeft") return "moveToBeginningOfLine";
    if (e.metaKey && k === "ArrowRight") return "moveToEndOfLine";
    if (e.metaKey && k === "ArrowUp") return "moveToBeginningOfDocument";
    if (e.metaKey && k === "ArrowDown") return "moveToEndOfDocument";
    if (e.altKey && k === "ArrowLeft") return "moveWordLeft";
    if (e.altKey && k === "ArrowRight") return "moveWordRight";
    return null;
  }
  if (e.ctrlKey && k === "ArrowLeft") return "moveWordLeft";
  if (e.ctrlKey && k === "ArrowRight") return "moveWordRight";
  if (k === "Home") return e.ctrlKey ? "moveToBeginningOfDocument" : "moveToBeginningOfLine";
  if (k === "End") return e.ctrlKey ? "moveToEndOfDocument" : "moveToEndOfLine";
  return null;
}

/** The commands for a shortcut, with the `…AndModifySelection` form for a Shift move; undefined for a plain key. */
export function commandsOf(e: KeyLike, mac: boolean): BrowserKeyCommand[] | undefined {
  const c = commandOf(e, mac);
  if (!c) return undefined;
  return [MOVES.has(c) && e.shiftKey ? (`${c}AndModifySelection` as BrowserKeyCommand) : c];
}

/** The fields of a DOM KeyboardEvent this mapping reads. */
export interface KeyLike { key: string; code?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }

/** The paste shortcut (Meta+V on a Mac, Ctrl+V elsewhere): left to the browser so a paste event brings the clipboard text. */
export const isPasteKey = (e: KeyLike, mac: boolean): boolean => e.key.toLowerCase() === "v" && !e.altKey && !!(mac ? e.metaKey : e.ctrlKey);

/** The copy shortcut (Meta+C on a Mac, Ctrl+C elsewhere): the canvas asks the page for its selection instead of sending the key. */
export const isCopyKey = (e: KeyLike, mac: boolean): boolean => e.key.toLowerCase() === "c" && !e.altKey && !e.shiftKey && !!(mac ? e.metaKey : e.ctrlKey);

/** A browser shortcut the canvas answers itself instead of sending to the page. */
export type NavShortcut = "back" | "forward" | "reload" | "address";

/** Alt+Left/Right, Cmd/Ctrl+R and Cmd/Ctrl+L (Cmd on a Mac, Ctrl elsewhere); null for any other key. */
export function navShortcut(e: KeyLike, mac: boolean): NavShortcut | null {
  const primary = mac ? e.metaKey : e.ctrlKey;
  const k = e.key.toLowerCase();
  if (e.altKey && !primary && !e.shiftKey) return k === "arrowleft" ? "back" : k === "arrowright" ? "forward" : null;
  if (primary && !e.altKey && !e.shiftKey) return k === "r" ? "reload" : k === "l" ? "address" : null;
  return null;
}

/** IME composition keys are not keystrokes of their own; the composed text arrives with compositionend. */
const composing = (e: KeyLike): boolean => !!e.isComposing || e.keyCode === 229;

/** Text a key types: one character with no Ctrl/Meta held; Enter types "\r" so forms submit. */
function textOf(e: KeyLike): string | undefined {
  if (e.key === "Enter") return "\r";
  if (e.ctrlKey || e.metaKey) return undefined;
  return [...e.key].length === 1 ? e.key : undefined;
}

/**
 * A key on the canvas as page input, or null for a key that is not sent (composition).
 * Down: a shortcut is a rawKeyDown with `commands` (Meta+A alone does nothing in headless Chrome); a typing key a keyDown with `text`;
 * any other key a rawKeyDown. Escape is sent like any key: while driving it belongs to the page.
 */
export function keyEvent(kind: "down" | "up", e: KeyLike, mac: boolean): StageInput | null {
  if (composing(e)) return null;
  const base = { type: "input_keyboard" as const, key: e.key, code: e.code ?? "", windowsVirtualKeyCode: virtualKeyCode(e.key, e.code), modifiers: modifiersOf(e) };
  if (kind === "up") return { ...base, eventType: "keyUp" };
  const commands = commandsOf(e, mac);
  if (commands) return { ...base, eventType: "rawKeyDown", commands };
  const text = textOf(e);
  return text === undefined ? { ...base, eventType: "rawKeyDown" } : { ...base, eventType: "keyDown", text };
}

/** CDP button of a pointer event: Ctrl+click on a Mac is a right click there, so it is one here too. */
export function buttonOf(button: number, e: { ctrlKey?: boolean }, mac: boolean): "left" | "middle" | "right" | "none" {
  if (button === 0) return mac && e.ctrlKey ? "right" : "left";
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "none";
}

/** The button held during a move, from the DOM `buttons` mask (1 left, 2 right, 4 middle). */
export const heldButton = (buttons: number): "left" | "middle" | "right" | "none" => (buttons & 1 ? "left" : buttons & 2 ? "right" : buttons & 4 ? "middle" : "none");

/** A second press within this long and this close counts as a double (triple…) click. */
export const CLICK_MS = 500;
export const CLICK_PX = 4;

/** Counts presses into click counts (1, 2, 3…), as the OS would for a real mouse. */
export class ClickCounter {
  private last: { x: number; y: number; at: number; button: string; count: number } | null = null;

  /** The clickCount of a press at x,y (client pixels) at `at` ms. */
  press(x: number, y: number, at: number, button: string): number {
    const l = this.last;
    const again = l && l.button === button && at - l.at <= CLICK_MS && Math.abs(x - l.x) <= CLICK_PX && Math.abs(y - l.y) <= CLICK_PX;
    const count = again ? l.count + 1 : 1;
    this.last = { x, y, at, button, count };
    return count;
  }
}

/** DOM WheelEvent delta modes. */
const LINE = 1;
const PAGE = 2;
/** Pixels per wheel line, as Chrome uses. */
export const LINE_PX = 16;

/** A wheel delta in pixels: lines ×16, pages × the view height. */
export const wheelPixels = (delta: number, mode: number, pageHeight: number): number => (mode === LINE ? delta * LINE_PX : mode === PAGE ? delta * pageHeight : delta);

/** A wheel turn in pixels. Chrome sends no sideways scroll for Shift+wheel on a mouse, so a vertical turn with Shift becomes a horizontal one. */
export function wheelDeltas(e: { deltaX: number; deltaY: number; deltaMode: number; shiftKey?: boolean }, pageHeight: number): { dx: number; dy: number } {
  const dx = wheelPixels(e.deltaX, e.deltaMode, pageHeight);
  const dy = wheelPixels(e.deltaY, e.deltaMode, pageHeight);
  return e.shiftKey && dx === 0 ? { dx: dy, dy: 0 } : { dx, dy };
}
