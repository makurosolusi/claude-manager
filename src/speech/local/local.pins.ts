// The files "This computer" needs, each pinned by address, size and checksum (docs/plans/speech-local-t2258.md).

export type LocalSet = "listen" | "listen-en" | "speak" | "voice";

/** The languages this computer listens in and the files each needs. */
export const LISTEN_SETS: Readonly<Record<string, "listen" | "listen-en">> = { id: "listen", ms: "listen", en: "listen-en", es: "listen-en", it: "listen-en", pt: "listen-en" };

/** What a file must be: its size and its checksum. */
export interface Pin {
  bytes: number;
  sum: `sha256:${string}` | `sha512:${string}`;
}

/** The pin is of the download; a `gz` file is stored unpacked and has a second pin for that. */
export type LocalFile = Pin & {
  /** Key in the record `ensureFiles` gives back. */
  name: string;
  url: string;
} & ({ unpack?: "tgz" } | { unpack: "gz"; unpacked: Pin });

const LISTEN_BASE = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/";
const SPEAK_BASE =
  "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/";
const ADDON_VERSION = "2.0.4";

const listenFile = (path: string, bytes: number, sha256: string): LocalFile => ({ name: path.slice(path.lastIndexOf("/") + 1), url: LISTEN_BASE + path, bytes, sum: `sha256:${sha256}` });
const packedFile = (path: string, bytes: number, sha256: string, unpackedBytes: number, unpackedSha256: string): LocalFile =>
  ({ ...listenFile(path, bytes, sha256), unpack: "gz", unpacked: { bytes: unpackedBytes, sum: `sha256:${unpackedSha256}` } });
const speakFile = (name: string, bytes: number, sha256: string): LocalFile => ({ name, url: SPEAK_BASE + name, bytes, sum: `sha256:${sha256}` });

const WASM = listenFile("web/tinyasr-relaxed.wasm", 881_201, "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d");
const ID_MS = packedFile(
  "models/id-ms.tzf.gz", 31_307_751, "6182c427226c7ac59e92690fb86cde8414eba8ecb41af1d048bfb19d0e552756",
  37_020_915, "6cf71c6dff66da4e56b82cba4aa1b2042674cd3da3ba599e84e9fdf9b3533b3b",
);
const EN_ES_IT_PT = packedFile(
  "models/en-es-it-pt.tzf.gz", 32_201_841, "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
  36_923_569, "93d31b5893148bc52012611ad0075fd84d1b51eee5b32bac8fca39fa1c8afdf3",
);
const SILERO = packedFile(
  "models/silero_vad.onnx.gz", 1_936_861, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
  2_204_103, "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
);

const VOICE_MODEL: LocalFile[] = [
  speakFile("duration_predictor.int8.onnx", 3_700_147, "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db"),
  speakFile("text_encoder.int8.onnx", 36_416_150, "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff"),
  speakFile("vector_estimator.int8.onnx", 78_400_833, "20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd"),
  speakFile("vocoder.int8.onnx", 25_991_073, "e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152"),
  speakFile("unicode_indexer.bin", 262_144, "8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30"),
  speakFile("voice.bin", 517_168, "67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8"),
  speakFile("tts.json", 8_253, "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09"),
];

/** Tells voices apart (WeSpeaker); the release tag is spelled that way. */
const PRINT_MODEL: LocalFile = {
  name: "wespeaker_en_voxceleb_resnet34_LM.onnx",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx",
  bytes: 26_530_589,
  sum: "sha256:ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b",
};

/** The voice engine's npm archive per `<platform>-<arch>`; its sum is npm's own. */
const ADDONS: Record<string, { pkg: string; bytes: number; sha512: string }> = {
  "darwin-arm64": { pkg: "darwin-arm64", bytes: 10_822_267, sha512: "s4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q==" },
  "darwin-x64": { pkg: "darwin-x64", bytes: 12_045_255, sha512: "5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q==" },
  "linux-x64": { pkg: "linux-x64", bytes: 11_957_555, sha512: "jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ==" },
  "linux-arm64": { pkg: "linux-arm64", bytes: 14_753_238, sha512: "iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA==" },
  "win32-x64": { pkg: "win-x64", bytes: 9_321_134, sha512: "Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g==" },
  "win32-arm64": { pkg: "win-arm64", bytes: 8_901_508, sha512: "kYLuNMj2Gl+smZhqwrxeVa1t+TyM4Q/flcQ05aAWgt9xZp82augzRZCOozrROZ+Ez/z4teI1d92KmNp5tB/lww==" },
};

/** The files of a set for this machine; "speak" and "voice" are empty where there is no voice engine for it. */
export function filesOf(set: LocalSet, platform: string = process.platform, arch: string = process.arch): LocalFile[] {
  if (set === "listen") return [WASM, ID_MS, SILERO];
  if (set === "listen-en") return [WASM, EN_ES_IT_PT, SILERO];
  const addon = ADDONS[`${platform}-${arch}`];
  if (!addon) return [];
  const url = `https://registry.npmjs.org/sherpa-onnx-${addon.pkg}/-/sherpa-onnx-${addon.pkg}-${ADDON_VERSION}.tgz`;
  const model = set === "voice" ? [PRINT_MODEL] : VOICE_MODEL;
  return [...model, { name: "sherpa-onnx.tgz", url, bytes: addon.bytes, sum: `sha512:${addon.sha512}`, unpack: "tgz" }];
}

/** Whether "This computer" is offered: 64 bit macOS, Windows and Linux with glibc. */
export function localSupported(platform: string, arch: string, musl: boolean): boolean {
  return !musl && `${platform}-${arch}` in ADDONS;
}
