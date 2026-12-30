// What a voice says when it is tried or sampled (pure; used by the server and the dashboard).

/** The default preview and Try speaking sentence per language; English for any other. */
export const SAMPLE_TEXT: Readonly<Record<string, string>> = {
  id: "Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.",
  en: "Hi, this is your manager. Your task is done and ready to check.",
};
export const sampleText = (lang: string): string => SAMPLE_TEXT[lang] ?? SAMPLE_TEXT.en!;
