import { join } from "node:path";
import { DESKTOP_NAME } from "./desktop.name.ts";

// The files of the helper app: what a release carries, and where each goes inside claude-manager.app.

export const HELPER_FILES = ["helper", "Info.plist", "AppIcon.icns", "version"] as const;

export type HelperBundle = Awaited<ReturnType<typeof readBundle>>;

/** The helper files to install, read up front so a broken build changes nothing. */
export async function readBundle(dir: string) {
  const files = new Map<(typeof HELPER_FILES)[number], Uint8Array>();
  for (const name of HELPER_FILES) {
    try {
      files.set(name, await Bun.file(join(dir, name)).bytes());
    } catch (err) {
      throw new Error(`the ${DESKTOP_NAME} helper file ${join(dir, name)} cannot be read: ${(err as Error).message}`, { cause: err });
    }
  }
  const info = new TextDecoder().decode(files.get("Info.plist"));
  const executable = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(info)?.[1] ?? "helper";
  return { files, executable, version: new TextDecoder().decode(files.get("version")).trim() };
}

export function writeApp(write: (path: string, data: Uint8Array, mode: number) => void, app: string, { files, executable }: HelperBundle): void {
  const contents = join(app, "Contents");
  write(join(contents, "MacOS", executable), files.get("helper")!, 0o755);
  write(join(contents, "Info.plist"), files.get("Info.plist")!, 0o644);
  write(join(contents, "Resources", "AppIcon.icns"), files.get("AppIcon.icns")!, 0o644);
  write(join(contents, "Resources", "version"), files.get("version")!, 0o644);
}
