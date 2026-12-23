// This page's running file uploads, so the dashboard's own restart waits for them (components/shell.system.tsx).

let running = 0;

/** Counts `upload` as running until it settles, also when it fails. */
export function whileUploading<T>(upload: Promise<T>): Promise<T> {
  running++;
  return upload.finally(() => { running--; });
}

export const uploadsBusy = (): boolean => running > 0;
