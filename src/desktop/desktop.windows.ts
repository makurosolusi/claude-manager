// The ordinary windows macOS knows of (layer 0), front to back, by number and owner only: no titles, no pictures.

export interface WindowId { id: number; pid: number }

/** Where the two frameworks are loaded from, and on which system; tests change them. */
export interface WindowSource { graphics?: string; foundation?: string; platform?: string }

const GRAPHICS = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics";
const FOUNDATION = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
// CGWindow.h, CFNumber.h, CFString.h
const ALL_WINDOWS = 0, ON_SCREEN_ONLY = 1, NO_DESKTOP_ELEMENTS = 16, NO_WINDOW = 0;
const SINT64 = 4, UTF8 = 0x08000100;
const KEYS = ["kCGWindowNumber", "kCGWindowOwnerPID", "kCGWindowLayer"];

function load(graphics: string, foundation: string): (onScreen: boolean) => WindowId[] {
  const { dlopen, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const cg = dlopen(graphics, { CGWindowListCopyWindowInfo: { args: ["u32", "u32"], returns: "ptr" } }).symbols;
  const cf = dlopen(foundation, {
    CFArrayGetCount: { args: ["ptr"], returns: "i64" },
    CFArrayGetValueAtIndex: { args: ["ptr", "i64"], returns: "ptr" },
    CFDictionaryGetValue: { args: ["ptr", "ptr"], returns: "ptr" },
    CFNumberGetValue: { args: ["ptr", "i32", "ptr"], returns: "bool" },
    CFStringCreateWithCString: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
    CFRelease: { args: ["ptr"], returns: "void" },
  }).symbols;
  const out = new BigInt64Array(1);

  return (onScreen) => {
    const made: NonNullable<ReturnType<typeof cf.CFStringCreateWithCString>>[] = [];
    try {
      const [number, owner, layer] = KEYS.map((name) => {
        const key = cf.CFStringCreateWithCString(null, ptr(Buffer.from(`${name}\0`)), UTF8);
        if (!key) throw new Error(`no CFString for ${name}`);
        made.push(key);
        return key;
      });
      const list = cg.CGWindowListCopyWindowInfo((onScreen ? ON_SCREEN_ONLY : ALL_WINDOWS) | NO_DESKTOP_ELEMENTS, NO_WINDOW);
      if (!list) throw new Error("no window list");
      made.push(list);
      const read = (window: (typeof made)[number], key: (typeof made)[number]): number => {
        const value = cf.CFDictionaryGetValue(window, key);
        if (!value || !cf.CFNumberGetValue(value, SINT64, ptr(out))) throw new Error("a window without its number, owner or layer");
        return Number(out[0]);
      };
      const windows: WindowId[] = [];
      const count = Number(cf.CFArrayGetCount(list));
      for (let i = 0; i < count; i++) {
        const window = cf.CFArrayGetValueAtIndex(list, i);
        if (!window) throw new Error(`no window at ${i} of ${count}`);
        if (read(window, layer!) === 0) windows.push({ id: read(window, number!), pid: read(window, owner!) });
      }
      return windows;
    } finally {
      for (const ref of made) cf.CFRelease(ref);
    }
  };
}

/** Null: not macOS, or the list cannot be read; the caller then records and closes nothing. The frameworks are loaded once. */
export function createWindowList({ graphics = GRAPHICS, foundation = FOUNDATION, platform = process.platform }: WindowSource = {}) {
  let list: ReturnType<typeof load> | null | undefined;
  let told = false;
  return (onScreen: boolean): WindowId[] | null => {
    if (platform !== "darwin" || list === null) return null;
    try {
      list ??= load(graphics, foundation);
      return list(onScreen);
    } catch (err) {
      list ??= null; // a failed load stays failed until the next start
      if (!told) console.error(`desktop: cannot read the window list: ${err instanceof Error ? err.message : String(err)}`);
      told = true;
      return null;
    }
  };
}

export const listWindows = createWindowList();
