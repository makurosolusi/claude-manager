// Its own file, with no imports: the web bundle reaches it through job.format.ts, which must not pull in a store.

/** The last part of a path: the only form of it a check shows. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
