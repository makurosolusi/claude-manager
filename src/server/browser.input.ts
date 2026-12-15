import { BROWSER_KEY_COMMANDS } from "./managers.types.ts";

// Page input from the owner's stage, checked and reduced to agent-browser's stream messages (wave 0 spikes b and d:
// `input_insert_text` types a paste as one input event; Meta shortcuts need rawKeyDown with `commands`).

/** Longest paste, in characters (code points). */
export const MAX_PASTE_CHARS = 10_000;
const MOUSE_EVENTS = ["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"];
const KEY_EVENTS = ["keyDown", "rawKeyDown", "keyUp", "char"];
const BUTTONS = ["left", "middle", "right", "none"];
const MAX_KEY_CHARS = 32;
/** Highest Windows virtual key code. */
const MAX_VK = 255;
const KEY_COMMANDS: readonly string[] = BROWSER_KEY_COMMANDS;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optNum = (v: unknown) => v === undefined || num(v);
const optStr = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max);
/** Alt 1 + Ctrl 2 + Meta 4 + Shift 8. */
const MAX_MODIFIERS = 15;
/** Chrome counts up to a triple click. */
const MAX_CLICKS = 3;
const optInt = (v: unknown, max: number) => v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max);
const optCommands = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= KEY_COMMANDS.length && v.every((c) => KEY_COMMANDS.includes(c as string)));

function pasteText(text: unknown): string | null {
  if (typeof text !== "string" || !text) return "binput: a paste needs non-empty text";
  return [...text].length > MAX_PASTE_CHARS ? `binput: paste is over ${MAX_PASTE_CHARS} characters` : null;
}

/**
 * The agent-browser stream messages for one page input event, or a 400 message. Mouse (wheel with deltaX/deltaY) and
 * key events pass through with only their known fields; `input_insert_text` goes as one message. `input_text` is the
 * v1 paste of pages loaded before v2: one keyDown with `text` per character.
 */
export function toUpstream(ev: unknown): Record<string, unknown>[] | string {
  const e = (typeof ev === "object" && ev !== null ? ev : {}) as Record<string, unknown>;
  if (e.type === "input_mouse") {
    if (!MOUSE_EVENTS.includes(e.eventType as string) || !num(e.x) || !num(e.y)) return `binput: a mouse event needs eventType (${MOUSE_EVENTS.join(", ")}), x and y`;
    if (e.button !== undefined && !BUTTONS.includes(e.button as string)) return `binput: button must be one of ${BUTTONS.join(", ")}`;
    if (![e.deltaX, e.deltaY].every(optNum)) return "binput: deltaX and deltaY must be numbers";
    if (!optInt(e.clickCount, MAX_CLICKS)) return `binput: clickCount must be an integer 0-${MAX_CLICKS}`;
    if (!optInt(e.modifiers, MAX_MODIFIERS)) return `binput: modifiers must be an integer 0-${MAX_MODIFIERS}`;
    const { eventType, x, y, button, clickCount, deltaX, deltaY, modifiers } = e;
    return [{ type: "input_mouse", eventType, x, y, button, clickCount, deltaX, deltaY, modifiers }];
  }
  if (e.type === "input_keyboard") {
    if (!KEY_EVENTS.includes(e.eventType as string) || typeof e.key !== "string" || !e.key || e.key.length > MAX_KEY_CHARS) return `binput: a key event needs eventType (${KEY_EVENTS.join(", ")}) and key`;
    if (!optStr(e.text, MAX_KEY_CHARS) || !optStr(e.code, MAX_KEY_CHARS)) return "binput: text and code must be short strings";
    if (!optInt(e.modifiers, MAX_MODIFIERS)) return `binput: modifiers must be an integer 0-${MAX_MODIFIERS}`;
    if (!optInt(e.windowsVirtualKeyCode, MAX_VK)) return `binput: windowsVirtualKeyCode must be an integer 0-${MAX_VK}`;
    if (!optCommands(e.commands)) return `binput: commands must be a list of ${KEY_COMMANDS.join(", ")}`;
    const { eventType, key, code, text, windowsVirtualKeyCode, modifiers, commands } = e;
    return [{ type: "input_keyboard", eventType, key, code, text, windowsVirtualKeyCode, modifiers, commands }];
  }
  if (e.type === "input_insert_text") {
    const why = pasteText(e.text);
    return why ?? [{ type: "input_insert_text", text: e.text }];
  }
  if (e.type === "input_text") {
    const why = pasteText(e.text);
    return why ?? [...(e.text as string)].map((ch) => ({ type: "input_keyboard", eventType: "keyDown", key: ch, text: ch }));
  }
  return 'binput: event.type must be "input_mouse", "input_keyboard", "input_insert_text" or "input_text"';
}
